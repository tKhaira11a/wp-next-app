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
 * Technischer Next.js-User (E-7, ARCHITECTURE.md §7.2 F-7).
 *
 * Next.js braucht WP_USER/WP_APP_PASS nur für
 *  1. die Vorschau: JWT-Login per GraphQL-Mutation `login`, danach Entwürfe lesen;
 *  2. die Middleware: GET /wp-json/redirection/v1/redirect.
 * Die Rolle nextpress_frontend hat Lese-/Vorschau-Rechte (edit_posts/edit_pages sind für
 * Entwürfe in WPGraphQL nötig). Damit diese Rechte nicht zum Schreiben taugen, sperrt diese
 * Klasse für die Rolle jeden REST-Aufruf außer dem Redirection-Lesezugriff, jede
 * GraphQL-Mutation außer login/refreshJwtAuthToken, den Admin-Bereich und XML-RPC.
 * Ein geleaktes App-Passwort erlaubt also Lesen, aber kein Schreiben (vorher: Administrator).
 */
final class NPVC_Frontend_Role {

	const ALLOWED_MUTATIONS = array( 'login', 'refreshJwtAuthToken' );

	public static function init(): void {
		add_filter( 'rest_pre_dispatch', array( __CLASS__, 'guard_rest' ), 5, 3 );
		add_filter( 'redirection_capability_check', array( __CLASS__, 'redirection_capability' ), 10, 2 );
		add_action( 'graphql_before_resolve_field', array( __CLASS__, 'guard_mutation' ), 5, 4 );
		add_action( 'admin_init', array( __CLASS__, 'guard_admin' ), 0 );
		add_filter( 'authenticate', array( __CLASS__, 'block_xmlrpc' ), 100 );
		add_filter( 'wp_is_application_passwords_available', array( __CLASS__, 'allow_internal_app_passwords' ) );
	}

	/**
	 * WordPress erlaubt App-Passwörter nur über HTTPS (oder in der Umgebung "local"). Next.js
	 * ruft WP aber im Docker-Netz per HTTP über den internen Hostnamen auf; ohne diese Freigabe
	 * scheitern Vorschau-Login und Redirection-Middleware. Freigegeben wird nur für Anfragen an
	 * den internen Host: dort verlassen die Zugangsdaten das Docker-Netz nicht. Öffentliche
	 * HTTP-Zugriffe brauchen weiterhin HTTPS. (Ein gefälschter Host-Header nützt Angreifern
	 * nichts: er gibt nur eigene Zugangsdaten unverschlüsselt preis.)
	 *
	 * @param bool $available Bisherige Entscheidung.
	 */
	public static function allow_internal_app_passwords( $available ): bool {
		if ( $available ) {
			return true;
		}
		$host = isset( $_SERVER['HTTP_HOST'] ) ? strtolower( sanitize_text_field( wp_unslash( $_SERVER['HTTP_HOST'] ) ) ) : '';
		$host = preg_replace( '/:\d+$/', '', $host );
		return '' !== $host && NPVC_Config::internal_wp_host() === $host;
	}

	/** @param WP_User|int|null $user */
	public static function is_frontend_user( $user = null ): bool {
		$user = null === $user ? wp_get_current_user() : ( $user instanceof WP_User ? $user : get_userdata( (int) $user ) );
		if ( ! $user instanceof WP_User || ! $user->exists() ) {
			return false;
		}
		// Administratoren sind nie betroffen, auch wenn sie die Markierungs-Capability hätten.
		return user_can( $user, NPVC_Roles::CAP_FRONTEND ) && ! user_can( $user, 'manage_options' );
	}

	private static function is_get(): bool {
		$method = isset( $_SERVER['REQUEST_METHOD'] ) ? strtoupper( sanitize_text_field( wp_unslash( $_SERVER['REQUEST_METHOD'] ) ) ) : '';
		return 'GET' === $method;
	}

	/**
	 * @param mixed           $result  Vorheriges Ergebnis.
	 * @param WP_REST_Server  $server  Server.
	 * @param WP_REST_Request $request Anfrage.
	 * @return mixed
	 */
	public static function guard_rest( $result, $server, $request ) {
		if ( null !== $result || ! self::is_frontend_user() ) {
			return $result;
		}
		$route = untrailingslashit( $request->get_route() );
		if ( 'GET' === $request->get_method() && '/redirection/v1/redirect' === $route ) {
			return $result;
		}
		return new WP_Error( 'npvc_rest_forbidden', __( 'Der Frontend-User darf diese Schnittstelle nicht nutzen.', 'nextpress-vibe-coder' ), array( 'status' => 403 ) );
	}

	/**
	 * Redirection prüft für GET /redirect die Capability redirection_cap_redirect_manage
	 * (Default: manage_options). Für den Frontend-User nur lesend freigeben.
	 *
	 * @param string $capability Zu prüfende Capability.
	 * @param string $permission Redirection-Berechtigung.
	 */
	public static function redirection_capability( $capability, $permission ): string {
		if ( 'redirection_cap_redirect_manage' === $permission && self::is_get() && self::is_frontend_user() ) {
			return NPVC_Roles::CAP_FRONTEND;
		}
		return (string) $capability;
	}

	/**
	 * @param mixed                                    $source  Quelle.
	 * @param array                                    $args    Argumente.
	 * @param mixed                                    $context Kontext.
	 * @param \GraphQL\Type\Definition\ResolveInfo|null $info    Feldinfo.
	 */
	public static function guard_mutation( $source, $args, $context, $info ): void {
		if ( ! $info || 'RootMutation' !== ( $info->parentType->name ?? '' ) ) {
			return;
		}
		if ( in_array( $info->fieldName, self::ALLOWED_MUTATIONS, true ) || ! self::is_frontend_user() ) {
			return;
		}
		throw new \GraphQL\Error\UserError( esc_html__( 'Der Frontend-User darf keine Mutationen ausführen.', 'nextpress-vibe-coder' ) );
	}

	public static function guard_admin(): void {
		if ( self::is_frontend_user() && ! wp_doing_ajax() ) {
			wp_die( esc_html__( 'Kein Zugriff auf den Admin-Bereich.', 'nextpress-vibe-coder' ), 403 );
		}
	}

	/**
	 * @param WP_User|WP_Error|null $user Ergebnis der Authentifizierung.
	 * @return WP_User|WP_Error|null
	 */
	public static function block_xmlrpc( $user ) {
		if ( defined( 'XMLRPC_REQUEST' ) && XMLRPC_REQUEST && $user instanceof WP_User && self::is_frontend_user( $user ) ) {
			return new WP_Error( 'npvc_xmlrpc_forbidden', __( 'XML-RPC ist für den Frontend-User gesperrt.', 'nextpress-vibe-coder' ) );
		}
		return $user;
	}
}
