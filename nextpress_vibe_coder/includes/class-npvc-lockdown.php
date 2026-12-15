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
 * Admin-Lockdown für Vibe-Coder (ARCHITECTURE.md §4).
 *
 * Betroffen sind User mit nextpress_vibe_chat, aber ohne edit_dashboard (Administratoren
 * behalten das normale Dashboard). Die Sperren sind serverseitig, nicht nur ausgeblendet:
 * - Admin-Seiten: Whitelist, alles andere → Redirect auf den Chat
 * - admin-ajax: Whitelist der Actions
 * - REST: Whitelist der Routen (sonst könnte wp/v2 an Changesets vorbei live schreiben)
 * - GraphQL: Anfragen laufen als anonymer Besucher (keine Mutationen, keine Entwürfe)
 * - XML-RPC: Login abgelehnt
 */
final class NPVC_Lockdown {

	/** Admin-Seiten (pagenow), die ohne page-Parameter erlaubt sind. */
	const ALLOWED_SCREENS = array( 'profile.php', 'async-upload.php', 'admin-ajax.php' );

	/**
	 * admin-ajax-Actions; eigene Actions mit Präfix npvc_ sind immer erlaubt.
	 * rest-nonce: wp.apiFetch erneuert darüber die REST-Nonce (Chat-App, M3).
	 */
	const ALLOWED_AJAX = array( 'heartbeat', 'rest-nonce' );

	public static function init(): void {
		add_action( 'admin_init', array( __CLASS__, 'guard_admin' ), 0 );
		// Seiten ohne Berechtigung beendet WP schon vor admin_init (menu.php) mit 403.
		add_action( 'admin_page_access_denied', array( __CLASS__, 'redirect_denied' ) );
		add_action( 'admin_menu', array( __CLASS__, 'strip_menu' ), 9999 );
		add_action( 'admin_bar_menu', array( __CLASS__, 'strip_admin_bar' ), 9999 );
		add_filter( 'login_redirect', array( __CLASS__, 'login_redirect' ), 100, 3 );
		add_filter( 'rest_pre_dispatch', array( __CLASS__, 'guard_rest' ), 5, 3 );
		add_filter( 'determine_current_user', array( __CLASS__, 'anonymize_graphql' ), 999 );
		add_action( 'init_graphql_request', array( __CLASS__, 'anonymize_graphql_request' ) );
		add_filter( 'authenticate', array( __CLASS__, 'block_xmlrpc' ), 100 );
	}

	/** @param WP_User|int|null $user */
	public static function is_locked( $user = null ): bool {
		$user = null === $user ? wp_get_current_user() : ( $user instanceof WP_User ? $user : get_userdata( (int) $user ) );
		if ( ! $user instanceof WP_User || ! $user->exists() ) {
			return false;
		}
		return user_can( $user, NPVC_Roles::CAP_CHAT ) && ! user_can( $user, 'edit_dashboard' );
	}

	public static function chat_url(): string {
		return admin_url( 'admin.php?page=' . NPVC_CHAT_PAGE );
	}

	public static function guard_admin(): void {
		if ( ! self::is_locked() ) {
			return;
		}
		global $pagenow;

		if ( wp_doing_ajax() ) {
			$action = isset( $_REQUEST['action'] ) ? sanitize_key( wp_unslash( $_REQUEST['action'] ) ) : ''; // phpcs:ignore WordPress.Security.NonceVerification
			if ( in_array( $action, self::ALLOWED_AJAX, true ) || str_starts_with( $action, 'npvc_' ) ) {
				return;
			}
			wp_die( -1, 403 );
		}

		$page = isset( $_GET['page'] ) ? sanitize_key( wp_unslash( $_GET['page'] ) ) : ''; // phpcs:ignore WordPress.Security.NonceVerification
		if ( 'admin.php' === $pagenow && NPVC_CHAT_PAGE === $page ) {
			return;
		}
		// M5: Komponenten-Seite und ihre Formular-Aktionen für Vibe-Coder-Admins (Capability + Nonce prüfen die Handler).
		if ( current_user_can( NPVC_Roles::CAP_COMPONENTS ) ) {
			if ( 'admin.php' === $pagenow && NPVC_Component_Admin::PAGE === $page ) {
				return;
			}
			$action = isset( $_REQUEST['action'] ) ? sanitize_key( wp_unslash( $_REQUEST['action'] ) ) : ''; // phpcs:ignore WordPress.Security.NonceVerification
			if ( 'admin-post.php' === $pagenow && in_array( $action, NPVC_Component_Admin::ACTIONS, true ) ) {
				return;
			}
		}
		if ( in_array( $pagenow, self::ALLOWED_SCREENS, true ) && '' === $page ) {
			return;
		}
		wp_safe_redirect( self::chat_url() );
		exit;
	}

	public static function redirect_denied(): void {
		if ( self::is_locked() ) {
			wp_safe_redirect( self::chat_url() );
			exit;
		}
	}

	public static function strip_menu(): void {
		if ( ! self::is_locked() ) {
			return;
		}
		global $menu, $submenu;
		foreach ( (array) $menu as $item ) {
			$slug = $item[2] ?? '';
			if ( NPVC_CHAT_PAGE !== $slug ) {
				remove_menu_page( $slug );
			}
		}
		// Untermenüs des Chats (z. B. Einstellungen) sind ohnehin per Capability geschützt.
		foreach ( array_keys( (array) $submenu ) as $parent ) {
			if ( NPVC_CHAT_PAGE !== $parent ) {
				unset( $submenu[ $parent ] );
			}
		}
	}

	public static function strip_admin_bar( WP_Admin_Bar $bar ): void {
		if ( ! self::is_locked() ) {
			return;
		}
		$keep = array( 'top-secondary', 'my-account', 'user-actions', 'user-info', 'edit-profile', 'logout' );
		foreach ( (array) $bar->get_nodes() as $node ) {
			if ( ! in_array( $node->id, $keep, true ) ) {
				$bar->remove_node( $node->id );
			}
		}
	}

	/**
	 * @param string           $redirect_to Ziel.
	 * @param string           $requested   Angefragtes Ziel.
	 * @param WP_User|WP_Error $user        User.
	 */
	public static function login_redirect( $redirect_to, $requested, $user ): string {
		return ( $user instanceof WP_User && self::is_locked( $user ) ) ? self::chat_url() : (string) $redirect_to;
	}

	/**
	 * @param mixed           $result  Vorheriges Ergebnis.
	 * @param WP_REST_Server  $server  Server.
	 * @param WP_REST_Request $request Anfrage.
	 * @return mixed
	 */
	public static function guard_rest( $result, $server, $request ) {
		if ( null !== $result || ! self::is_locked() ) {
			return $result;
		}
		$route  = untrailingslashit( $request->get_route() );
		$method = $request->get_method();

		$allowed = str_starts_with( $route . '/', '/nextpress-vibe/v1/' )
			|| ( '/wp/v2/users/me' === $route && 'GET' === $method )
			|| ( '/wp/v2/media' === $route && 'POST' === $method )
			// Abilities nur mit Run-Token des Agents (nicht per Cookie): sonst ginge es am Chat vorbei.
			|| ( null !== NPVC_Run_Token::context() && NPVC_Run_Token::route_allowed( $route ) );

		if ( $allowed ) {
			return $result;
		}
		return new WP_Error(
			'npvc_rest_forbidden',
			__( 'Diese Schnittstelle ist für Vibe-Coder gesperrt.', 'nextpress-vibe-coder' ),
			array( 'status' => 403 )
		);
	}

	/**
	 * GraphQL für gesperrte User als anonymer Besucher ausführen (auch bei JWT/App-Passwort).
	 *
	 * @param int|false $user_id Ermittelter User.
	 * @return int|false
	 */
	public static function anonymize_graphql( $user_id ) {
		static $busy = false;
		if ( $busy || ! $user_id || ! self::is_graphql_request() ) {
			return $user_id;
		}
		$busy = true;
		// Kein user_can() hier: dessen Filter (user_has_cap anderer Plugins) rufen
		// wp_get_current_user() auf, das wieder determine_current_user auslöst (Endlosschleife).
		// Die Rollen-Capabilities (allcaps) reichen für die Entscheidung.
		$user   = get_userdata( (int) $user_id );
		$caps   = $user instanceof WP_User ? $user->allcaps : array();
		$locked = ! empty( $caps[ NPVC_Roles::CAP_CHAT ] ) && empty( $caps['edit_dashboard'] );
		$busy   = false;
		return $locked ? 0 : $user_id;
	}

	public static function anonymize_graphql_request(): void {
		if ( self::is_locked() ) {
			wp_set_current_user( 0 );
		}
	}

	private static function is_graphql_request(): bool {
		if ( function_exists( 'is_graphql_http_request' ) ) {
			return (bool) is_graphql_http_request();
		}
		return class_exists( '\WPGraphQL\Router' ) && \WPGraphQL\Router::is_graphql_http_request();
	}

	/**
	 * @param WP_User|WP_Error|null $user Ergebnis der Authentifizierung.
	 * @return WP_User|WP_Error|null
	 */
	public static function block_xmlrpc( $user ) {
		if ( defined( 'XMLRPC_REQUEST' ) && XMLRPC_REQUEST && $user instanceof WP_User && self::is_locked( $user ) ) {
			return new WP_Error( 'npvc_xmlrpc_forbidden', __( 'XML-RPC ist für Vibe-Coder gesperrt.', 'nextpress-vibe-coder' ) );
		}
		return $user;
	}
}
