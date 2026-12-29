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
 * REST für die Komponenten-Pipeline:
 *  - Upload von Komponenten-Quellen im Chat (User, Cookie + Nonce, Capability "nextpress_vibe_components")
 *  - interne Routen für den vibe-builder (nur HMAC, kein User-Kontext)
 */
final class NPVC_Builder_Rest {

	const NS = 'nextpress-vibe/v1';

	public static function init(): void {
		add_action( 'rest_api_init', array( __CLASS__, 'routes' ) );
	}

	public static function routes(): void {
		register_rest_route(
			self::NS,
			'/conversations/(?P<id>\d+)/component-sources',
			array(
				'methods'             => 'POST',
				'callback'            => array( __CLASS__, 'upload' ),
				'permission_callback' => static function ( WP_REST_Request $r ) {
					if ( ! NPVC_Components::can_use() ) {
						return false;
					}
					return NPVC_Chat_Rest::own_conversation( $r );
				},
			)
		);

		// M7: frühere Version einer Quelle wiederherstellen (z. B. Stand vor den AI-Anpassungen).
		register_rest_route(
			self::NS,
			'/conversations/(?P<id>\d+)/component-sources/(?P<source>\d+)/restore',
			array(
				'methods'             => 'POST',
				'callback'            => array( __CLASS__, 'restore' ),
				'permission_callback' => static function ( WP_REST_Request $r ) {
					if ( ! NPVC_Components::can_use() ) {
						return false;
					}
					return NPVC_Chat_Rest::own_conversation( $r );
				},
				'args'                => array(
					'revision' => array(
						'type'     => 'integer',
						'required' => true,
					),
				),
			)
		);

		$builder = static fn( WP_REST_Request $r ) => NPVC_Builder_Client::verify( $r );
		$job     = static function ( WP_REST_Request $r ) {
			if ( ! NPVC_Builder_Client::verify( $r ) ) {
				return false;
			}
			$job = NPVC_Components::job( (int) $r['id'] );
			return $job && 'running' === $job['status'];
		};
		register_rest_route( self::NS, '/internal/builder/claim', array( 'methods' => 'POST', 'callback' => array( __CLASS__, 'claim' ), 'permission_callback' => $builder ) );
		register_rest_route( self::NS, '/internal/builder/rebuild-request', array( 'methods' => 'POST', 'callback' => static fn() => rest_ensure_response( NPVC_Components::rebuild_request() ), 'permission_callback' => $builder ) );
		foreach ( array( 'progress', 'schema', 'verify', 'finish' ) as $action ) {
			register_rest_route(
				self::NS,
				'/internal/builder/jobs/(?P<id>\d+)/' . $action,
				array(
					'methods'             => 'POST',
					'callback'            => array( __CLASS__, 'job_' . $action ),
					'permission_callback' => $job,
				)
			);
		}
	}

	/* ------------------------------------------------------------------ */
	/* Upload                                                              */
	/* ------------------------------------------------------------------ */

	public static function upload( WP_REST_Request $request ) {
		$conversation_id = (int) $request['id'];
		$upload          = NPVC_Components::read_upload( $request->get_file_params() );
		if ( is_wp_error( $upload ) ) {
			return $upload;
		}
		// M7: Dateien zu einer bestehenden Komponente derselben Unterhaltung nachreichen (neue Version).
		$add_to = (int) $request->get_param( 'source_id' );
		if ( $add_to ) {
			$existing = NPVC_Components::source( $add_to );
			if ( ! $existing || (int) $existing['user_id'] !== get_current_user_id() || (int) $existing['conversation_id'] !== $conversation_id ) {
				return new WP_Error( 'npvc_source_not_found', __( 'Diese Komponente gibt es in der Unterhaltung nicht.', 'nextpress-vibe-coder' ), array( 'status' => 404 ) );
			}
			$id = NPVC_Components::add_files( $existing, get_current_user_id(), $upload['name'], $upload['files'] );
		} else {
			$id = NPVC_Components::store_source( get_current_user_id(), $conversation_id, 'upload', $upload['name'], $upload['files'] );
		}
		if ( is_wp_error( $id ) ) {
			return $id;
		}
		$source   = NPVC_Components::source( $id );
		$analysis = NPVC_Builder_Client::configured() ? NPVC_Components::analyze( $source ) : null;
		if ( is_wp_error( $analysis ) && 'npvc_source_invalid' === $analysis->get_error_code() && ! $add_to ) {
			global $wpdb;
			$wpdb->delete( NPVC_Db::table( 'component_sources' ), array( 'id' => $id ) );
			return $analysis;
		}
		return new WP_REST_Response(
			array(
				'sourceId' => $id,
				'name'     => $upload['name'],
				'addedTo'  => $add_to ? $add_to : null,
				'revision' => (int) $source['revision'],
				'added'    => $add_to ? array_map( static fn( $c ) => $c['path'], (array) $source['changes'] ) : null,
				'files'    => array_map( static fn( $f ) => $f['path'], $source['files'] ),
				'analysis' => is_array( $analysis ) ? NPVC_Components::analysis_brief( $analysis ) : null,
			),
			201
		);
	}

	public static function restore( WP_REST_Request $request ) {
		$source = NPVC_Components::source( (int) $request['source'] );
		if ( ! $source || (int) $source['user_id'] !== get_current_user_id() || (int) $source['conversation_id'] !== (int) $request['id'] ) {
			return new WP_Error( 'npvc_source_not_found', __( 'Diese Komponente gibt es in der Unterhaltung nicht.', 'nextpress-vibe-coder' ), array( 'status' => 404 ) );
		}
		$result = NPVC_Components::restore( $source, (int) $request['revision'], get_current_user_id() );
		return is_wp_error( $result ) ? $result : rest_ensure_response( $result );
	}

	/* ------------------------------------------------------------------ */
	/* Builder                                                             */
	/* ------------------------------------------------------------------ */

	public static function claim() {
		return rest_ensure_response( array( 'job' => NPVC_Components::claim() ) );
	}

	public static function job_progress( WP_REST_Request $request ) {
		$params = (array) $request->get_json_params();
		NPVC_Components::progress( NPVC_Components::job( (int) $request['id'] ), (string) ( $params['step'] ?? '' ), (string) ( $params['message'] ?? '' ), isset( $params['log'] ) ? (string) $params['log'] : null );
		return rest_ensure_response( array( 'ok' => true ) );
	}

	/**
	 * Nach Änderung von staged/current: Diese Anfrage hat die Registry schon neu gelesen
	 * (CPTs/GraphQL-Typen registriert). Caches leeren, damit GraphQL und Rewrite-Regeln aktuell sind.
	 */
	public static function job_schema() {
		wp_cache_flush();
		foreach ( array( 'graphql_schema', 'graphql_schema_types' ) as $transient ) {
			delete_transient( $transient );
		}
		flush_rewrite_rules( false );
		return rest_ensure_response( array( 'ok' => true ) );
	}

	/** Sind die Blöcke der Slugs aus dem aktiven Release registriert? */
	public static function job_verify( WP_REST_Request $request ) {
		$slugs   = array_map( 'strval', (array) ( $request->get_json_params()['slugs'] ?? array() ) );
		$active  = array();
		if ( class_exists( 'NextPress_Component_Registry' ) ) {
			foreach ( NextPress_Component_Registry::instance()->all() as $component ) {
				if ( WP_Block_Type_Registry::get_instance()->is_registered( $component['blockName'] ) ) {
					$active[] = $component['slug'];
				}
			}
		}
		return rest_ensure_response( array( 'missing' => array_values( array_diff( $slugs, $active ) ) ) );
	}

	public static function job_finish( WP_REST_Request $request ) {
		NPVC_Components::finish( NPVC_Components::job( (int) $request['id'] ), (array) $request->get_json_params() );
		return rest_ensure_response( array( 'ok' => true ) );
	}
}
