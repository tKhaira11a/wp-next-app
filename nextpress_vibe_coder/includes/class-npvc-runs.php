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
 * Konversationen, Nachrichten und Runs (Datenzugriff).
 *
 * Nachrichten-Content ist eine Liste von Parts:
 *   {type:text,text} | {type:image,attachmentId} | {type:tool_call,id,name,input}
 *   | {type:tool_result,toolCallId,name,ok,content} | {type:changeset_ref,changesetId}
 */
final class NPVC_Runs {

	/** Laufzeit-Obergrenze eines Runs (Sekunden), muss zum Agent passen. */
	const MAX_SECONDS = 600;

	const MAX_RUNS_PER_HOUR = 60;

	/* ------------------------------------------------------------------ */
	/* Konversationen                                                      */
	/* ------------------------------------------------------------------ */

	public static function create_conversation( int $user_id, string $title = '' ): int {
		global $wpdb;
		$now = NPVC_Db::now();
		$wpdb->insert(
			NPVC_Db::table( 'conversations' ),
			array(
				'user_id'    => $user_id,
				'title'      => mb_substr( $title, 0, 200 ),
				'status'     => 'active',
				'created_at' => $now,
				'updated_at' => $now,
			)
		);
		return (int) $wpdb->insert_id;
	}

	public static function conversation( int $id ): ?array {
		global $wpdb;
		$row = $wpdb->get_row( $wpdb->prepare( 'SELECT * FROM ' . NPVC_Db::table( 'conversations' ) . ' WHERE id = %d', $id ), ARRAY_A ); // phpcs:ignore
		return $row ? $row : null;
	}

	/** @return array<int, array> */
	public static function conversations( int $user_id, int $limit = 100 ): array {
		global $wpdb;
		return (array) $wpdb->get_results( // phpcs:ignore
			$wpdb->prepare(
				'SELECT id, title, status, created_at, updated_at FROM ' . NPVC_Db::table( 'conversations' ) . " WHERE user_id = %d AND status = 'active' ORDER BY updated_at DESC, id DESC LIMIT %d", // phpcs:ignore
				$user_id,
				$limit
			),
			ARRAY_A
		);
	}

	public static function update_conversation( int $id, array $fields ): void {
		global $wpdb;
		$fields['updated_at'] = NPVC_Db::now();
		$wpdb->update( NPVC_Db::table( 'conversations' ), $fields, array( 'id' => $id ) );
	}

	/* ------------------------------------------------------------------ */
	/* Nachrichten                                                         */
	/* ------------------------------------------------------------------ */

	public static function add_message( int $conversation_id, ?int $run_id, string $role, array $parts ): int {
		global $wpdb;
		$wpdb->insert(
			NPVC_Db::table( 'messages' ),
			array(
				'conversation_id' => $conversation_id,
				'run_id'          => $run_id,
				'role'            => $role,
				'content'         => NPVC_Db::encode( array_values( $parts ) ),
				'created_at'      => NPVC_Db::now(),
			)
		);
		self::update_conversation( $conversation_id, array() );
		return (int) $wpdb->insert_id;
	}

	/** @return array<int, array{id:int,run_id:?int,role:string,content:array,created_at:string}> */
	public static function messages( int $conversation_id ): array {
		global $wpdb;
		$rows = (array) $wpdb->get_results( // phpcs:ignore
			$wpdb->prepare( 'SELECT * FROM ' . NPVC_Db::table( 'messages' ) . ' WHERE conversation_id = %d ORDER BY id ASC', $conversation_id ), // phpcs:ignore
			ARRAY_A
		);
		return array_map(
			static function ( $row ) {
				return array(
					'id'         => (int) $row['id'],
					'run_id'     => null === $row['run_id'] ? null : (int) $row['run_id'],
					'role'       => (string) $row['role'],
					'content'    => (array) NPVC_Db::decode( $row['content'] ),
					'created_at' => (string) $row['created_at'],
				);
			},
			$rows
		);
	}

	/* ------------------------------------------------------------------ */
	/* Runs                                                                */
	/* ------------------------------------------------------------------ */

	public static function create_run( int $conversation_id, int $user_id, string $provider, string $model ): int {
		global $wpdb;
		$wpdb->insert(
			NPVC_Db::table( 'runs' ),
			array(
				'conversation_id' => $conversation_id,
				'user_id'         => $user_id,
				'status'          => 'queued',
				'provider'        => $provider,
				'model'           => mb_substr( $model, 0, 200 ),
				'started_at'      => NPVC_Db::now(),
			)
		);
		return (int) $wpdb->insert_id;
	}

	public static function get( int $id ): ?array {
		global $wpdb;
		$row = $wpdb->get_row( $wpdb->prepare( 'SELECT * FROM ' . NPVC_Db::table( 'runs' ) . ' WHERE id = %d', $id ), ARRAY_A ); // phpcs:ignore
		return $row ? $row : null;
	}

	public static function update_run( int $id, array $fields ): void {
		global $wpdb;
		$wpdb->update( NPVC_Db::table( 'runs' ), $fields, array( 'id' => $id ) );
	}

	/** Beendet einen Run (nur aus queued/running; ein beendeter Run bleibt beendet). */
	public static function finish_run( int $id, string $status, array $fields = array() ): bool {
		global $wpdb;
		$fields['status']   = $status;
		$fields['ended_at'] = NPVC_Db::now();
		$sets               = array();
		$values             = array();
		foreach ( $fields as $key => $value ) {
			$sets[]   = "`$key` = %s";
			$values[] = $value;
		}
		$values[] = $id;
		$sql      = 'UPDATE ' . NPVC_Db::table( 'runs' ) . ' SET ' . implode( ', ', $sets ) . " WHERE id = %d AND status IN ('queued','running')";
		return (bool) $wpdb->query( $wpdb->prepare( $sql, $values ) ); // phpcs:ignore
	}

	/** Laufender Run der Konversation; hängengebliebene (Agent abgestürzt) werden dabei beendet. */
	public static function active_run( int $conversation_id ): ?array {
		global $wpdb;
		$row = $wpdb->get_row( // phpcs:ignore
			$wpdb->prepare( 'SELECT * FROM ' . NPVC_Db::table( 'runs' ) . " WHERE conversation_id = %d AND status IN ('queued','running') ORDER BY id DESC LIMIT 1", $conversation_id ), // phpcs:ignore
			ARRAY_A
		);
		if ( ! $row ) {
			return null;
		}
		$started = strtotime( $row['started_at'] . ' UTC' );
		if ( $started && time() - $started > self::MAX_SECONDS + 120 ) {
			self::finish_run( (int) $row['id'], 'failed', array( 'error_code' => 'stale', 'error_message' => 'Run hat das Zeitlimit überschritten.' ) );
			return null;
		}
		return $row;
	}

	public static function runs_last_hour( int $user_id ): int {
		global $wpdb;
		return (int) $wpdb->get_var( // phpcs:ignore
			$wpdb->prepare( 'SELECT COUNT(*) FROM ' . NPVC_Db::table( 'runs' ) . ' WHERE user_id = %d AND started_at > %s', $user_id, gmdate( 'Y-m-d H:i:s', time() - HOUR_IN_SECONDS ) ) // phpcs:ignore
		);
	}

	/* ------------------------------------------------------------------ */
	/* Verlauf für den Agent                                               */
	/* ------------------------------------------------------------------ */

	/**
	 * Wandelt die gespeicherten Nachrichten in das Provider-neutrale Format des Agents.
	 * Bilder werden nur für die letzte Nutzer-Nachricht als Base64 mitgeschickt, ältere als Textverweis
	 * (spart Tokens; die AI kann sie über media-get erneut ansehen).
	 *
	 * @return array<int, array>
	 */
	public static function history_for_agent( int $conversation_id ): array {
		$messages  = self::messages( $conversation_id );
		$last_user = null;
		foreach ( $messages as $i => $message ) {
			if ( 'user' === $message['role'] ) {
				$last_user = $i;
			}
		}
		$out = array();
		foreach ( $messages as $i => $message ) {
			switch ( $message['role'] ) {
				case 'user':
					$parts = array();
					foreach ( $message['content'] as $part ) {
						if ( 'text' === ( $part['type'] ?? '' ) ) {
							$parts[] = array( 'type' => 'text', 'text' => (string) $part['text'] );
						} elseif ( 'component_source' === ( $part['type'] ?? '' ) ) {
							$source  = NPVC_Components::source( (int) ( $part['sourceId'] ?? 0 ) );
							$parts[] = array(
								'type' => 'text',
								'text' => $source
									? sprintf( '[Uploaded component source: source_id %1$d, "%2$s", files: %3$s. Use component-analyze with this source_id.]', (int) $source['id'], $source['name'], implode( ', ', array_map( static fn( $f ) => $f['path'], $source['files'] ) ) )
									: '[Uploaded component source (deleted)]',
							);
						} elseif ( 'image' === ( $part['type'] ?? '' ) ) {
							$id      = (int) ( $part['attachmentId'] ?? 0 );
							$parts[] = array(
								'type' => 'text',
								'text' => sprintf( '[Angehängtes Bild: Medien-ID %d, URL %s]', $id, (string) wp_get_attachment_url( $id ) ),
							);
							if ( $i === $last_user ) {
								$image = self::image_base64( $id );
								if ( $image ) {
									$parts[] = $image;
								}
							}
						}
					}
					if ( $parts ) {
						$out[] = array( 'role' => 'user', 'content' => $parts );
					}
					break;
				case 'assistant':
					$text  = '';
					$calls = array();
					foreach ( $message['content'] as $part ) {
						if ( 'text' === ( $part['type'] ?? '' ) ) {
							$text .= (string) $part['text'];
						} elseif ( 'tool_call' === ( $part['type'] ?? '' ) ) {
							$calls[] = array(
								'id'        => (string) $part['id'],
								'name'      => (string) $part['name'],
								'arguments' => (object) ( is_array( $part['input'] ?? null ) ? $part['input'] : array() ),
							);
						}
					}
					$out[] = array( 'role' => 'assistant', 'text' => $text, 'toolCalls' => $calls );
					break;
				case 'system_note':
					foreach ( $message['content'] as $part ) {
						if ( 'package_check' !== ( $part['type'] ?? '' ) ) {
							continue;
						}
						$out[] = array(
							'role'    => 'user',
							'content' => array(
								array(
									'type' => 'text',
									'text' => self::package_note( $part ),
								),
							),
						);
					}
					break;
				case 'tool':
					foreach ( $message['content'] as $part ) {
						if ( 'tool_result' === ( $part['type'] ?? '' ) ) {
							$out[] = array(
								'role'       => 'tool',
								'toolCallId' => (string) $part['toolCallId'],
								'content'    => (string) $part['content'],
								'isError'    => empty( $part['ok'] ),
							);
						}
					}
					break;
			}
		}
		return self::repair_tool_pairs( $out );
	}

	/** Ergebnis einer Paket-Prüfung als Kontext für das Modell (das System prüft, die AI erklärt nur). */
	private static function package_note( array $check ): string {
		$name = (string) ( $check['name'] ?? '' );
		if ( ! empty( $check['ok'] ) ) {
			$slugs = implode( ', ', array_map( static fn( $c ) => (string) $c['slug'] . ' (' . (string) $c['variant'] . ')', (array) ( $check['components'] ?? array() ) ) );
			return sprintf( '[System: The user uploaded the component package "%1$s". It passed the package contract check and was proposed as code changeset #%2$d: %3$s. The user must click "Übernehmen" to build it. Do not call component-analyze or component-propose for it and do not change its code. Blocks can be placed after the build succeeded.]', $name, (int) ( $check['changesetId'] ?? 0 ), $slugs );
		}
		$lines = array();
		foreach ( array_slice( (array) ( $check['problems'] ?? array() ), 0, 25 ) as $problem ) {
			if ( 'error' === ( $problem['severity'] ?? '' ) ) {
				$lines[] = '- ' . NPVC_Components::problem_line( (array) $problem );
			}
		}
		return sprintf( "[System: The user uploaded the component package \"%1\$s\". It was REJECTED by the package contract check; nothing was integrated. The user sees this error list. You cannot fix or edit uploaded packages: explain the errors in plain German if asked and point to COMPONENT-PACKAGE-SPEC.md and \"npm run vibe:validate\". Errors:\n%2\$s]", $name, implode( "\n", $lines ) );
	}

	/**
	 * Provider verlangen zu jedem Tool-Call ein Ergebnis direkt danach. Nach einem Abbruch kann
	 * eines fehlen: dann wird ein Platzhalter eingefügt bzw. ein verwaistes Ergebnis entfernt.
	 */
	private static function repair_tool_pairs( array $messages ): array {
		$out     = array();
		$pending = array();
		foreach ( $messages as $message ) {
			if ( 'tool' === $message['role'] ) {
				if ( isset( $pending[ $message['toolCallId'] ] ) ) {
					unset( $pending[ $message['toolCallId'] ] );
					$out[] = $message;
				}
				continue;
			}
			foreach ( array_keys( $pending ) as $id ) {
				$out[] = array( 'role' => 'tool', 'toolCallId' => (string) $id, 'content' => 'Abgebrochen.', 'isError' => true );
			}
			$pending = array();
			if ( 'assistant' === $message['role'] ) {
				foreach ( $message['toolCalls'] as $call ) {
					$pending[ $call['id'] ] = true;
				}
			}
			$out[] = $message;
		}
		foreach ( array_keys( $pending ) as $id ) {
			$out[] = array( 'role' => 'tool', 'toolCallId' => (string) $id, 'content' => 'Abgebrochen.', 'isError' => true );
		}
		return $out;
	}

	/**
	 * Bild als Base64 (Größe "large", max. ~1,5 MB), damit auch lokale Modelle es sehen,
	 * ohne interne URLs abrufen zu müssen.
	 *
	 * @return array{type:string,mediaType:string,base64:string}|null
	 */
	public static function image_base64( int $attachment_id ): ?array {
		$mime = (string) get_post_mime_type( $attachment_id );
		if ( ! in_array( $mime, array( 'image/jpeg', 'image/png', 'image/gif', 'image/webp' ), true ) ) {
			return null;
		}
		$file  = (string) get_attached_file( $attachment_id );
		$sized = image_get_intermediate_size( $attachment_id, 'large' );
		if ( is_array( $sized ) && ! empty( $sized['path'] ) ) {
			$candidate = trailingslashit( (string) wp_get_upload_dir()['basedir'] ) . $sized['path'];
			if ( is_readable( $candidate ) ) {
				$file = $candidate;
				$mime = (string) ( $sized['mime-type'] ?? $mime );
			}
		}
		if ( '' === $file || ! is_readable( $file ) || filesize( $file ) > 1536 * 1024 ) {
			return null;
		}
		return array(
			'type'      => 'image',
			'mediaType' => $mime,
			'base64'    => base64_encode( (string) file_get_contents( $file ) ),
		);
	}
}
