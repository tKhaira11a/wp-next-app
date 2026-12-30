<?php
/*
 *  Copyright (C) 2026 Tarik Khairalla (khairalla-code)
 *   https://khairalla-code.com | https://github.com/tKhaira11a/wp-next-app-complete-.git
 *
 *  This program is free software: you can redistribute it and/or modify it under the terms of the GNU General Public License as published by the Free Software Foundation, either version 3 of the License, or (at your option) any later version.
 *
 *  This program is distributed in the hope that it will be useful, but WITHOUT ANY WARRANTY; without even the implied warranty of MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the GNU General Public License for more details.
 *
 *  You should have received a copy of the GNU General Public License along with this program. If not, see <https://www.gnu.org/licenses/>.
 *
 */

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

/**
 * REST für die Chat-UI (Cookie + Nonce) und interne Endpunkte für den vibe-agent (Run-Token).
 *
 * UI:
 *   GET/POST   /conversations                 Liste / neu
 *   GET/PATCH/DELETE /conversations/{id}       lesen (Nachrichten, Changesets, aktiver Run) / umbenennen / archivieren
 *   POST       /conversations/{id}/runs        Nachricht senden, Run starten
 *   GET        /runs/{id}/events               Event-Stream (SSE-Proxy zum Agent), ?after=seq
 *   DELETE     /runs/{id}                      Run abbrechen
 *   GET        /changesets/{id}                Zusammenfassung
 *   POST       /changesets/{id}/(apply|discard|revert)
 * Agent (Run-Token, nur interner Host):
 *   POST       /internal/runs/{id}/messages    Assistent-/Tool-Nachrichten speichern
 *   POST       /internal/runs/{id}/finish      Run beenden, liefert die Changeset-Zusammenfassung
 */
final class NPVC_Chat_Rest {

	const NS = 'nextpress-vibe/v1';

	const MAX_TEXT        = 8000;
	const MAX_ATTACHMENTS = 4;

	public static function init(): void {
		add_action( 'rest_api_init', array( __CLASS__, 'routes' ) );
	}

	public static function routes(): void {
		$chat = static fn() => current_user_can( NPVC_Roles::CAP_CHAT );

		register_rest_route(
			self::NS,
			'/conversations',
			array(
				array(
					'methods'             => 'GET',
					'callback'            => array( __CLASS__, 'list_conversations' ),
					'permission_callback' => $chat,
				),
				array(
					'methods'             => 'POST',
					'callback'            => array( __CLASS__, 'create_conversation' ),
					'permission_callback' => $chat,
					'args'                => array( 'title' => array( 'type' => 'string', 'default' => '', 'maxLength' => 200 ) ),
				),
			)
		);
		register_rest_route(
			self::NS,
			'/conversations/(?P<id>\d+)',
			array(
				array(
					'methods'             => 'GET',
					'callback'            => array( __CLASS__, 'get_conversation' ),
					'permission_callback' => array( __CLASS__, 'own_conversation' ),
				),
				array(
					'methods'             => 'PATCH',
					'callback'            => array( __CLASS__, 'rename_conversation' ),
					'permission_callback' => array( __CLASS__, 'own_conversation' ),
					'args'                => array( 'title' => array( 'type' => 'string', 'required' => true, 'maxLength' => 200 ) ),
				),
				array(
					'methods'             => 'DELETE',
					'callback'            => array( __CLASS__, 'archive_conversation' ),
					'permission_callback' => array( __CLASS__, 'own_conversation' ),
				),
			)
		);
		register_rest_route(
			self::NS,
			'/conversations/(?P<id>\d+)/runs',
			array(
				'methods'             => 'POST',
				'callback'            => array( __CLASS__, 'start_run' ),
				'permission_callback' => array( __CLASS__, 'own_conversation' ),
				'args'                => array(
					'text'        => array( 'type' => 'string', 'default' => '', 'maxLength' => self::MAX_TEXT ),
					'attachments' => array(
						'type'     => 'array',
						'default'  => array(),
						'maxItems' => self::MAX_ATTACHMENTS,
						'items'    => array( 'type' => 'integer' ),
					),
					'sources'     => array(
						'type'     => 'array',
						'default'  => array(),
						'maxItems' => 3,
						'items'    => array( 'type' => 'integer' ),
					),
				),
			)
		);
		register_rest_route(
			self::NS,
			'/runs/(?P<id>\d+)',
			array(
				'methods'             => 'DELETE',
				'callback'            => array( __CLASS__, 'cancel_run' ),
				'permission_callback' => array( __CLASS__, 'own_run' ),
			)
		);
		register_rest_route(
			self::NS,
			'/runs/(?P<id>\d+)/events',
			array(
				'methods'             => 'GET',
				'callback'            => array( __CLASS__, 'stream_events' ),
				'permission_callback' => array( __CLASS__, 'own_run' ),
				'args'                => array(
					'after' => array( 'type' => 'integer', 'default' => 0, 'minimum' => 0 ),
					'mode'  => array( 'type' => 'string', 'enum' => array( 'sse', 'poll' ), 'default' => 'sse' ),
				),
			)
		);
		register_rest_route(
			self::NS,
			'/changesets/(?P<id>\d+)',
			array(
				'methods'             => 'GET',
				'callback'            => static fn( WP_REST_Request $r ) => rest_ensure_response( NPVC_Changesets::summary( (int) $r['id'] ) ),
				'permission_callback' => array( __CLASS__, 'own_changeset' ),
			)
		);
		foreach ( array( 'apply', 'discard', 'revert' ) as $action ) {
			register_rest_route(
				self::NS,
				'/changesets/(?P<id>\d+)/' . $action,
				array(
					'methods'             => 'POST',
					'callback'            => array( __CLASS__, 'changeset_' . $action ),
					'permission_callback' => static function ( WP_REST_Request $r ) {
						return current_user_can( NPVC_Roles::CAP_APPLY ) && true === self::own_changeset( $r );
					},
				)
			);
		}

		// Interne Endpunkte: Authentifizierung ausschließlich über das Run-Token.
		$internal = static function ( WP_REST_Request $r ) {
			$ctx = NPVC_Run_Token::context();
			return $ctx && (int) $r['id'] === $ctx['run'];
		};
		register_rest_route(
			self::NS,
			'/internal/runs/(?P<id>\d+)/messages',
			array(
				'methods'             => 'POST',
				'callback'            => array( __CLASS__, 'internal_messages' ),
				'permission_callback' => $internal,
			)
		);
		register_rest_route(
			self::NS,
			'/internal/runs/(?P<id>\d+)/finish',
			array(
				'methods'             => 'POST',
				'callback'            => array( __CLASS__, 'internal_finish' ),
				'permission_callback' => $internal,
			)
		);
	}

	/* ------------------------------------------------------------------ */
	/* Rechte                                                              */
	/* ------------------------------------------------------------------ */

	public static function own_conversation( WP_REST_Request $request ) {
		if ( ! current_user_can( NPVC_Roles::CAP_CHAT ) || NPVC_Run_Token::context() ) {
			return false;
		}
		$conversation = NPVC_Runs::conversation( (int) $request['id'] );
		if ( ! $conversation || (int) $conversation['user_id'] !== get_current_user_id() || 'active' !== $conversation['status'] ) {
			return new WP_Error( 'npvc_not_found', __( 'Unterhaltung nicht gefunden.', 'nextpress-vibe-coder' ), array( 'status' => 404 ) );
		}
		return true;
	}

	public static function own_run( WP_REST_Request $request ) {
		if ( ! current_user_can( NPVC_Roles::CAP_CHAT ) || NPVC_Run_Token::context() ) {
			return false;
		}
		$run = NPVC_Runs::get( (int) $request['id'] );
		if ( ! $run || (int) $run['user_id'] !== get_current_user_id() ) {
			return new WP_Error( 'npvc_not_found', __( 'Run nicht gefunden.', 'nextpress-vibe-coder' ), array( 'status' => 404 ) );
		}
		return true;
	}

	public static function own_changeset( WP_REST_Request $request ) {
		if ( ! current_user_can( NPVC_Roles::CAP_CHAT ) || NPVC_Run_Token::context() ) {
			return false;
		}
		$changeset = NPVC_Changesets::get( (int) $request['id'] );
		if ( ! $changeset || ( (int) $changeset['user_id'] !== get_current_user_id() && ! current_user_can( 'manage_options' ) ) ) {
			return new WP_Error( 'npvc_not_found', __( 'Änderung nicht gefunden.', 'nextpress-vibe-coder' ), array( 'status' => 404 ) );
		}
		return true;
	}

	/* ------------------------------------------------------------------ */
	/* Konversationen                                                      */
	/* ------------------------------------------------------------------ */

	public static function list_conversations() {
		$items = array_map(
			static fn( $row ) => array(
				'id'        => (int) $row['id'],
				'title'     => '' !== $row['title'] ? $row['title'] : __( 'Neue Unterhaltung', 'nextpress-vibe-coder' ),
				'updatedAt' => $row['updated_at'],
			),
			NPVC_Runs::conversations( get_current_user_id() )
		);
		return rest_ensure_response( $items );
	}

	public static function create_conversation( WP_REST_Request $request ) {
		$id = NPVC_Runs::create_conversation( get_current_user_id(), sanitize_text_field( (string) $request['title'] ) );
		return rest_ensure_response( self::conversation_payload( $id ) );
	}

	public static function get_conversation( WP_REST_Request $request ) {
		return rest_ensure_response( self::conversation_payload( (int) $request['id'] ) );
	}

	public static function rename_conversation( WP_REST_Request $request ) {
		NPVC_Runs::update_conversation( (int) $request['id'], array( 'title' => mb_substr( sanitize_text_field( (string) $request['title'] ), 0, 200 ) ) );
		return rest_ensure_response( self::conversation_payload( (int) $request['id'] ) );
	}

	public static function archive_conversation( WP_REST_Request $request ) {
		NPVC_Runs::update_conversation( (int) $request['id'], array( 'status' => 'archived' ) );
		return rest_ensure_response( array( 'archived' => true ) );
	}

	/** Gesamter Zustand einer Konversation für die UI. */
	public static function conversation_payload( int $id ): array {
		$conversation = NPVC_Runs::conversation( $id );
		$labels       = self::ability_labels();
		$messages     = array();
		foreach ( NPVC_Runs::messages( $id ) as $message ) {
			$parts = array();
			foreach ( $message['content'] as $part ) {
				switch ( $part['type'] ?? '' ) {
					case 'image':
						$aid     = (int) ( $part['attachmentId'] ?? 0 );
						$thumb   = wp_get_attachment_image_src( $aid, 'medium' );
						$parts[] = array(
							'type'         => 'image',
							'attachmentId' => $aid,
							'url'          => $thumb ? $thumb[0] : (string) wp_get_attachment_url( $aid ),
						);
						break;
					case 'component_source':
						$source  = NPVC_Components::source( (int) ( $part['sourceId'] ?? 0 ) );
						$parts[] = array(
							'type'     => 'component_source',
							'sourceId' => (int) ( $part['sourceId'] ?? 0 ),
							'name'     => $source ? (string) $source['name'] : '',
							'files'    => $source ? array_map( static fn( $f ) => $f['path'], $source['files'] ) : array(),
						);
						break;
					case 'tool_call':
						$parts[] = array(
							'type'  => 'tool_call',
							'id'    => (string) $part['id'],
							'name'  => (string) $part['name'],
							'label' => $labels[ $part['name'] ] ?? (string) $part['name'],
						);
						break;
					case 'tool_result':
						$parts[] = array(
							'type'       => 'tool_result',
							'toolCallId' => (string) $part['toolCallId'],
							'ok'         => ! empty( $part['ok'] ),
							'error'      => empty( $part['ok'] ) ? mb_substr( (string) $part['content'], 0, 300 ) : '',
						);
						break;
					default:
						$parts[] = $part;
				}
			}
			$messages[] = array(
				'id'        => $message['id'],
				'runId'     => $message['run_id'],
				'role'      => $message['role'],
				'parts'     => $parts,
				'createdAt' => $message['created_at'],
			);
		}
		$changesets = array();
		foreach ( NPVC_Changesets::for_conversation( $id ) as $row ) {
			$summary = NPVC_Changesets::summary( (int) $row['id'] );
			if ( $summary && $summary['items'] ) {
				$changesets[ (string) $row['id'] ] = $summary;
			}
		}
		$run = NPVC_Runs::active_run( $id );
		return array(
			'id'         => $id,
			'title'      => $conversation ? (string) $conversation['title'] : '',
			'messages'   => $messages,
			'changesets' => (object) $changesets,
			'activeRun'  => $run ? array( 'id' => (int) $run['id'], 'status' => $run['status'] ) : null,
		);
	}

	/** Lesbare Namen der Werkzeuge (Ability-Labels) für Tool-Schritte im Chat. */
	private static function ability_labels(): array {
		$out = array();
		if ( function_exists( 'wp_get_abilities' ) ) {
			foreach ( wp_get_abilities( array( 'category' => NPVC_Abilities::CATEGORY ) ) as $ability ) {
				$out[ $ability->get_name() ] = $ability->get_label();
			}
		}
		return $out;
	}

	/* ------------------------------------------------------------------ */
	/* Runs                                                                */
	/* ------------------------------------------------------------------ */

	public static function start_run( WP_REST_Request $request ) {
		$conversation_id = (int) $request['id'];
		$user_id         = get_current_user_id();
		$text            = trim( sanitize_textarea_field( (string) $request['text'] ) );
		$attachments     = array_values( array_unique( array_map( 'intval', (array) $request['attachments'] ) ) );

		$sources = array_values( array_unique( array_map( 'intval', (array) $request['sources'] ) ) );
		foreach ( $sources as $sid ) {
			if ( ! NPVC_Components::can_use() || is_wp_error( NPVC_Components::own_source( $sid, $conversation_id ) ) ) {
				return new WP_Error( 'npvc_source', __( 'Eine hochgeladene Komponente gehört nicht zu dieser Unterhaltung.', 'nextpress-vibe-coder' ), array( 'status' => 400 ) );
			}
		}
		if ( '' === $text && ! $attachments && ! $sources ) {
			return new WP_Error( 'npvc_empty', __( 'Bitte eine Nachricht eingeben.', 'nextpress-vibe-coder' ), array( 'status' => 400 ) );
		}
		foreach ( $attachments as $aid ) {
			if ( 'attachment' !== get_post_type( $aid ) || ! wp_attachment_is_image( $aid ) || ! current_user_can( 'edit_post', $aid ) ) {
				return new WP_Error( 'npvc_attachment', __( 'Ein Anhang ist kein (eigenes) Bild.', 'nextpress-vibe-coder' ), array( 'status' => 400 ) );
			}
		}
		if ( NPVC_Runs::active_run( $conversation_id ) ) {
			return new WP_Error( 'npvc_busy', __( 'In dieser Unterhaltung läuft bereits eine Anfrage.', 'nextpress-vibe-coder' ), array( 'status' => 409 ) );
		}
		if ( NPVC_Runs::runs_last_hour( $user_id ) >= NPVC_Runs::MAX_RUNS_PER_HOUR ) {
			return new WP_Error( 'npvc_rate_limited', __( 'Zu viele Anfragen in der letzten Stunde. Bitte später erneut versuchen.', 'nextpress-vibe-coder' ), array( 'status' => 429 ) );
		}
		$settings = NPVC_Settings::get();
		if ( '' === $settings['model'] ) {
			return new WP_Error( 'npvc_not_configured', __( 'Es ist noch kein AI-Provider eingerichtet. Bitte einen Administrator, das in den Vibe-Coder-Einstellungen zu tun.', 'nextpress-vibe-coder' ), array( 'status' => 409 ) );
		}
		$api_key = NPVC_Settings::has_api_key() ? NPVC_Settings::api_key() : '';
		if ( is_wp_error( $api_key ) ) {
			return new WP_Error( 'npvc_key', __( 'Der gespeicherte API-Key kann nicht entschlüsselt werden. Bitte einen Administrator, ihn neu einzugeben.', 'nextpress-vibe-coder' ), array( 'status' => 500 ) );
		}

		// Nachricht speichern (auch wenn der Agent gleich scheitert: sie soll im Verlauf stehen).
		$parts = array();
		if ( '' !== $text ) {
			$parts[] = array( 'type' => 'text', 'text' => $text );
		}
		foreach ( $sources as $sid ) {
			$parts[] = array( 'type' => 'component_source', 'sourceId' => $sid );
		}
		foreach ( $attachments as $aid ) {
			$parts[] = array( 'type' => 'image', 'attachmentId' => $aid );
			update_post_meta( $aid, '_nextpress_vibe_conversation', $conversation_id );
		}
		$conversation = NPVC_Runs::conversation( $conversation_id );
		if ( '' === (string) $conversation['title'] && '' !== $text ) {
			NPVC_Runs::update_conversation( $conversation_id, array( 'title' => wp_trim_words( $text, 8, '…' ) ) );
		}

		$run_id = NPVC_Runs::create_run( $conversation_id, $user_id, $settings['provider_type'], $settings['model'] );
		NPVC_Runs::add_message( $conversation_id, $run_id, 'user', $parts );
		$token = NPVC_Run_Token::issue( $user_id, $run_id, $conversation_id );
		// Vor dem Aufruf auf "running": der Agent ruft sofort Abilities mit dem Token auf.
		NPVC_Runs::update_run( $run_id, array( 'status' => 'running', 'token_jti' => $token['jti'] ) );

		$user     = wp_get_current_user();
		$response = NPVC_Agent_Client::request(
			'POST',
			'/v1/runs',
			array(
				'runId'          => $run_id,
				'conversationId' => $conversation_id,
				'token'          => $token['token'],
				'wpUrl'          => NPVC_Config::internal_wp_url(),
				'locale'         => get_user_locale( $user ),
				'user'           => array( 'displayName' => $user->display_name ),
				'site'           => array(
					'name' => get_bloginfo( 'name' ),
					'url'  => defined( 'HEADLESS_URL' ) && HEADLESS_URL ? HEADLESS_URL : home_url(),
				),
				'provider'       => NPVC_Settings::to_agent_config( $settings, (string) $api_key ),
				'messages'       => NPVC_Runs::history_for_agent( $conversation_id ),
				'limits'         => array(
					'maxRounds'  => (int) apply_filters( 'npvc_max_rounds', 25 ),
					'maxSeconds' => NPVC_Runs::MAX_SECONDS,
				),
			),
			20
		);
		unset( $api_key );

		if ( is_wp_error( $response ) || 202 !== $response['status'] ) {
			$code = is_wp_error( $response ) ? $response->get_error_code() : 'agent_' . $response['status'];
			NPVC_Runs::finish_run( $run_id, 'failed', array( 'error_code' => $code, 'error_message' => 'Agent hat den Run nicht angenommen.' ) );
			NPVC_Runs::add_message( $conversation_id, $run_id, 'system_note', array( array( 'type' => 'error', 'text' => __( 'Der AI-Dienst ist gerade nicht erreichbar. Bitte später erneut versuchen.', 'nextpress-vibe-coder' ) ) ) );
			return new WP_Error( 'npvc_agent_unavailable', __( 'Der AI-Dienst ist gerade nicht erreichbar. Bitte später erneut versuchen.', 'nextpress-vibe-coder' ), array( 'status' => 503 ) );
		}
		return new WP_REST_Response(
			array(
				'runId'        => $run_id,
				'conversation' => self::conversation_payload( $conversation_id ),
			),
			202
		);
	}

	public static function cancel_run( WP_REST_Request $request ) {
		$id  = (int) $request['id'];
		$run = NPVC_Runs::get( $id );
		if ( ! in_array( $run['status'], array( 'queued', 'running' ), true ) ) {
			return rest_ensure_response( array( 'status' => $run['status'] ) );
		}
		$response = NPVC_Agent_Client::request( 'POST', '/v1/runs/' . $id . '/cancel', array(), 10 );
		// Der Agent meldet das Ende selbst über /finish. Ist er nicht erreichbar, hier beenden.
		if ( is_wp_error( $response ) || 404 === $response['status'] ) {
			NPVC_Runs::finish_run( $id, 'cancelled', array( 'error_code' => 'cancelled' ) );
		}
		return rest_ensure_response( array( 'status' => 'cancelling' ) );
	}

	/**
	 * Event-Stream des Runs: SSE-Proxy (resumable über ?after bzw. Last-Event-ID) oder Long-Polling (mode=poll).
	 */
	public static function stream_events( WP_REST_Request $request ) {
		$id    = (int) $request['id'];
		$after = (int) $request['after'];
		$last  = $request->get_header( 'last_event_id' );
		if ( null !== $last && is_numeric( $last ) ) {
			$after = max( $after, (int) $last );
		}
		$run = NPVC_Runs::get( $id );
		if ( ! in_array( $run['status'], array( 'queued', 'running' ), true ) ) {
			// Run ist beendet: der Agent hat ihn evtl. schon vergessen. Dem Client das Ende melden.
			$end = array(
				'seq'    => $after + 1,
				'type'   => 'end',
				'status' => $run['status'],
			);
			if ( 'poll' === $request['mode'] ) {
				return rest_ensure_response( array( 'events' => array( $end ), 'done' => true ) );
			}
			self::sse_headers();
			echo 'id: ' . (int) $end['seq'] . "\ndata: " . wp_json_encode( $end ) . "\n\n"; // phpcs:ignore
			exit;
		}

		$path = '/v1/runs/' . $id . '/events?after=' . $after;
		if ( 'poll' === $request['mode'] ) {
			$response = NPVC_Agent_Client::request( 'GET', $path . '&mode=poll', null, 35 );
			if ( is_wp_error( $response ) ) {
				return new WP_Error( 'npvc_agent_unavailable', __( 'Der AI-Dienst ist nicht erreichbar.', 'nextpress-vibe-coder' ), array( 'status' => 503 ) );
			}
			return rest_ensure_response( $response['body'] );
		}

		self::sse_headers();
		NPVC_Agent_Client::stream(
			$path,
			static function ( string $chunk ) {
				echo $chunk; // phpcs:ignore -- SSE-Daten des Agents (JSON-Events), unverändert durchgereicht.
				flush();
			},
			300
		);
		exit;
	}

	private static function sse_headers(): void {
		@set_time_limit( 0 ); // phpcs:ignore
		@ini_set( 'zlib.output_compression', '0' ); // phpcs:ignore
		ignore_user_abort( false );
		while ( ob_get_level() > 0 ) {
			ob_end_clean();
		}
		status_header( 200 );
		header( 'Content-Type: text/event-stream; charset=utf-8' );
		header( 'Cache-Control: no-cache, no-transform' );
		header( 'X-Accel-Buffering: no' );
		echo ": stream\n\n";
		flush();
	}

	/* ------------------------------------------------------------------ */
	/* Changesets                                                          */
	/* ------------------------------------------------------------------ */

	public static function changeset_apply( WP_REST_Request $request ) {
		$changeset = NPVC_Changesets::get( (int) $request['id'] );
		if ( NPVC_Runs::active_run( (int) $changeset['conversation_id'] ) ) {
			return new WP_Error( 'npvc_busy', __( 'Bitte warten, bis die AI fertig ist.', 'nextpress-vibe-coder' ), array( 'status' => 409 ) );
		}
		$result = NPVC_Changesets::apply( (int) $request['id'], get_current_user_id() );
		if ( ! is_wp_error( $result ) ) {
			NPVC_Runs::add_message( (int) $changeset['conversation_id'], null, 'system_note', array( array( 'type' => 'changeset_event', 'changesetId' => (int) $changeset['id'], 'event' => 'code' === $changeset['kind'] ? 'build_started' : 'applied' ) ) );
		}
		return is_wp_error( $result ) ? $result : rest_ensure_response( $result );
	}

	public static function changeset_discard( WP_REST_Request $request ) {
		$changeset = NPVC_Changesets::get( (int) $request['id'] );
		if ( NPVC_Runs::active_run( (int) $changeset['conversation_id'] ) ) {
			return new WP_Error( 'npvc_busy', __( 'Bitte warten, bis die AI fertig ist.', 'nextpress-vibe-coder' ), array( 'status' => 409 ) );
		}
		$result = NPVC_Changesets::discard( (int) $request['id'] );
		if ( ! is_wp_error( $result ) ) {
			NPVC_Runs::add_message( (int) $changeset['conversation_id'], null, 'system_note', array( array( 'type' => 'changeset_event', 'changesetId' => (int) $changeset['id'], 'event' => 'discarded' ) ) );
		}
		return is_wp_error( $result ) ? $result : rest_ensure_response( NPVC_Changesets::summary( (int) $request['id'] ) );
	}

	public static function changeset_revert( WP_REST_Request $request ) {
		$changeset = NPVC_Changesets::get( (int) $request['id'] );
		$result    = NPVC_Changesets::revert( (int) $request['id'], get_current_user_id() );
		if ( ! is_wp_error( $result ) ) {
			NPVC_Runs::add_message( (int) $changeset['conversation_id'], null, 'system_note', array( array( 'type' => 'changeset_event', 'changesetId' => (int) $changeset['id'], 'event' => 'code' === $changeset['kind'] ? 'revert_started' : 'reverted' ) ) );
		}
		return is_wp_error( $result ) ? $result : rest_ensure_response( $result );
	}

	/* ------------------------------------------------------------------ */
	/* Intern (Agent)                                                      */
	/* ------------------------------------------------------------------ */

	public static function internal_messages( WP_REST_Request $request ) {
		$run      = NPVC_Runs::get( (int) $request['id'] );
		$messages = $request->get_json_params()['messages'] ?? null;
		if ( ! is_array( $messages ) || count( $messages ) > 50 ) {
			return new WP_Error( 'npvc_invalid', 'messages: list expected', array( 'status' => 400 ) );
		}
		$saved = 0;
		foreach ( $messages as $message ) {
			$role  = $message['role'] ?? '';
			$parts = self::clean_parts( (array) ( $message['parts'] ?? array() ) );
			if ( ! in_array( $role, array( 'assistant', 'tool' ), true ) || ! $parts ) {
				continue;
			}
			NPVC_Runs::add_message( (int) $run['conversation_id'], (int) $run['id'], $role, $parts );
			++$saved;
		}
		return rest_ensure_response( array( 'saved' => $saved ) );
	}

	/** Nur bekannte Part-Typen und begrenzte Größen speichern (Agent-Ausgaben sind nicht vertrauenswürdig). */
	private static function clean_parts( array $parts ): array {
		$out = array();
		foreach ( $parts as $part ) {
			switch ( $part['type'] ?? '' ) {
				case 'text':
					$text = mb_substr( (string) ( $part['text'] ?? '' ), 0, 20000 );
					if ( '' !== trim( $text ) ) {
						$out[] = array( 'type' => 'text', 'text' => $text );
					}
					break;
				case 'tool_call':
					$out[] = array(
						'type'  => 'tool_call',
						'id'    => mb_substr( (string) ( $part['id'] ?? '' ), 0, 100 ),
						'name'  => mb_substr( (string) ( $part['name'] ?? '' ), 0, 100 ),
						'input' => is_array( $part['input'] ?? null ) ? $part['input'] : array(),
					);
					break;
				case 'tool_result':
					$out[] = array(
						'type'       => 'tool_result',
						'toolCallId' => mb_substr( (string) ( $part['toolCallId'] ?? '' ), 0, 100 ),
						'name'       => mb_substr( (string) ( $part['name'] ?? '' ), 0, 100 ),
						'ok'         => ! empty( $part['ok'] ),
						'content'    => mb_substr( (string) ( $part['content'] ?? '' ), 0, 20000 ),
					);
					break;
			}
		}
		return $out;
	}

	public static function internal_finish( WP_REST_Request $request ) {
		$run    = NPVC_Runs::get( (int) $request['id'] );
		$params = (array) $request->get_json_params();
		$status = in_array( $params['status'] ?? '', array( 'done', 'failed', 'cancelled' ), true ) ? $params['status'] : 'failed';
		NPVC_Runs::finish_run(
			(int) $run['id'],
			$status,
			array(
				'rounds'        => (int) ( $params['rounds'] ?? 0 ),
				'tokens_in'     => (int) ( $params['tokensIn'] ?? 0 ),
				'tokens_out'    => (int) ( $params['tokensOut'] ?? 0 ),
				'error_code'    => mb_substr( sanitize_key( (string) ( $params['errorCode'] ?? '' ) ), 0, 60 ),
				'error_message' => mb_substr( sanitize_text_field( (string) ( $params['errorMessage'] ?? '' ) ), 0, 500 ),
			)
		);
		$conversation_id = (int) $run['conversation_id'];
		if ( 'failed' === $status ) {
			$message = mb_substr( sanitize_text_field( (string) ( $params['userMessage'] ?? '' ) ), 0, 500 );
			// Originalmeldung des Providers (vom Agenten gekürzt und ohne Secrets), damit die Ursache sichtbar ist.
			$detail = mb_substr( sanitize_text_field( (string) ( $params['userDetail'] ?? '' ) ), 0, 300 );
			$part   = array( 'type' => 'error', 'text' => '' !== $message ? $message : __( 'Die Anfrage ist fehlgeschlagen.', 'nextpress-vibe-coder' ) );
			if ( '' !== $detail ) {
				$part['detail'] = $detail;
			}
			NPVC_Runs::add_message( $conversation_id, (int) $run['id'], 'system_note', array( $part ) );
		}
		$changeset = NPVC_Changesets::open_for( $conversation_id );
		$summary   = $changeset ? NPVC_Changesets::summary( (int) $changeset['id'] ) : null;
		if ( $summary && $summary['items'] ) {
			NPVC_Runs::add_message( $conversation_id, (int) $run['id'], 'system_note', array( array( 'type' => 'changeset_ref', 'changesetId' => (int) $changeset['id'] ) ) );
		} else {
			$summary = null;
		}
		$code = NPVC_Changesets::open_for( $conversation_id, 'code' );
		if ( $code && NPVC_Changesets::ops( (int) $code['id'] ) ) {
			NPVC_Runs::add_message( $conversation_id, (int) $run['id'], 'system_note', array( array( 'type' => 'changeset_ref', 'changesetId' => (int) $code['id'] ) ) );
			$summary = $summary ? $summary : NPVC_Changesets::summary( (int) $code['id'] );
		}
		return rest_ensure_response( array( 'changeset' => $summary ) );
	}
}
