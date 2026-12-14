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
 * Run-Token (ADR-2): Der vibe-agent ruft Abilities im Namen des auslösenden Users auf.
 *
 * Format: base64url(JSON{uid,run,conv,exp,jti}) . "." . base64url(HMAC-SHA256)
 * Schlüssel: aus den WP-Salts abgeleitet. Der Agent kennt ihn nicht und kann daher keine
 * Tokens für andere User oder Runs erzeugen (anders als mit VIBE_AGENT_SECRET).
 *
 * Akzeptiert wird ein Token nur
 *  - im Header "Authorization: NextpressRun <token>",
 *  - für Anfragen an den internen Host (wie App-Passwörter, nie über das öffentliche HTTP),
 *  - auf /wp-abilities/v1/abilities/nextpress-vibe/* , /wp-abilities/v1/abilities (Liste)
 *    und /nextpress-vibe/v1/internal/*,
 *  - solange der Run den Status "running" hat und die jti passt.
 * Danach greifen die normalen Capability-Prüfungen: der Agent kann nie mehr als der User.
 */
final class NPVC_Run_Token {

	const SCHEME   = 'NextpressRun';
	const LIFETIME = 1800;

	/** @var array{uid:int,run:int,conv:int}|null Kontext der aktuellen, per Token authentifizierten Anfrage. */
	private static $context = null;

	public static function init(): void {
		add_filter( 'determine_current_user', array( __CLASS__, 'authenticate' ), 30 );
	}

	private static function key(): string {
		return hash_hmac( 'sha256', 'npvc-run-token', wp_salt( 'auth' ) );
	}

	private static function b64( string $raw ): string {
		return rtrim( strtr( base64_encode( $raw ), '+/', '-_' ), '=' );
	}

	private static function unb64( string $text ) {
		return base64_decode( strtr( $text, '-_', '+/' ), true );
	}

	/**
	 * @return array{token:string,jti:string}
	 */
	public static function issue( int $user_id, int $run_id, int $conversation_id, int $lifetime = self::LIFETIME ): array {
		$jti     = bin2hex( random_bytes( 16 ) );
		$payload = self::b64(
			(string) wp_json_encode(
				array(
					'uid'  => $user_id,
					'run'  => $run_id,
					'conv' => $conversation_id,
					'exp'  => time() + $lifetime,
					'jti'  => $jti,
				)
			)
		);
		return array(
			'token' => $payload . '.' . self::b64( hash_hmac( 'sha256', $payload, self::key(), true ) ),
			'jti'   => $jti,
		);
	}

	/**
	 * Prüft Signatur und Ablauf (ohne DB).
	 *
	 * @return array{uid:int,run:int,conv:int,exp:int,jti:string}|null
	 */
	public static function parse( string $token ): ?array {
		$parts = explode( '.', $token );
		if ( 2 !== count( $parts ) ) {
			return null;
		}
		$expected = self::b64( hash_hmac( 'sha256', $parts[0], self::key(), true ) );
		if ( ! hash_equals( $expected, $parts[1] ) ) {
			return null;
		}
		$json = self::unb64( $parts[0] );
		$data = false === $json ? null : json_decode( $json, true );
		if ( ! is_array( $data ) || ! isset( $data['uid'], $data['run'], $data['conv'], $data['exp'], $data['jti'] ) ) {
			return null;
		}
		if ( (int) $data['exp'] < time() ) {
			return null;
		}
		return array(
			'uid'  => (int) $data['uid'],
			'run'  => (int) $data['run'],
			'conv' => (int) $data['conv'],
			'exp'  => (int) $data['exp'],
			'jti'  => (string) $data['jti'],
		);
	}

	/** Pfad der aktuellen REST-Anfrage (vor dem Routing, daher selbst ermittelt). */
	private static function request_route(): string {
		$route = '';
		if ( isset( $_GET['rest_route'] ) ) { // phpcs:ignore WordPress.Security.NonceVerification
			$route = (string) wp_unslash( $_GET['rest_route'] ); // phpcs:ignore
		} elseif ( isset( $_SERVER['REQUEST_URI'] ) ) {
			$path   = (string) wp_parse_url( (string) wp_unslash( $_SERVER['REQUEST_URI'] ), PHP_URL_PATH ); // phpcs:ignore
			$prefix = '/' . rest_get_url_prefix();
			$pos    = strpos( $path, $prefix . '/' );
			if ( false === $pos ) {
				return '';
			}
			$route = substr( $path, $pos + strlen( $prefix ) );
		}
		return '/' . ltrim( rawurldecode( $route ), '/' );
	}

	public static function route_allowed( string $route ): bool {
		$route = untrailingslashit( $route );
		return '/wp-abilities/v1/abilities' === $route
			|| str_starts_with( $route, '/wp-abilities/v1/abilities/nextpress-vibe/' )
			|| str_starts_with( $route, '/nextpress-vibe/v1/internal/' );
	}

	private static function header_token(): ?string {
		$header = $_SERVER['HTTP_AUTHORIZATION'] ?? ( $_SERVER['REDIRECT_HTTP_AUTHORIZATION'] ?? '' ); // phpcs:ignore
		$header = trim( (string) $header );
		if ( 0 !== stripos( $header, self::SCHEME . ' ' ) ) {
			return null;
		}
		return trim( substr( $header, strlen( self::SCHEME ) + 1 ) );
	}

	private static function internal_host(): bool {
		$host = isset( $_SERVER['HTTP_HOST'] ) ? strtolower( (string) wp_unslash( $_SERVER['HTTP_HOST'] ) ) : ''; // phpcs:ignore
		$host = (string) preg_replace( '/:\d+$/', '', $host );
		return '' !== $host && NPVC_Config::internal_wp_host() === $host;
	}

	/**
	 * @param int|false $user_id
	 * @return int|false
	 */
	public static function authenticate( $user_id ) {
		$token = self::header_token();
		if ( null === $token ) {
			return $user_id;
		}
		// Ein Run-Token gilt nur hier; anderswo bleibt die Anfrage anonym (kein Fallback auf Cookies).
		if ( ! self::internal_host() || ! self::route_allowed( self::request_route() ) ) {
			return false;
		}
		$data = self::parse( $token );
		if ( null === $data ) {
			return false;
		}
		$run = NPVC_Runs::get( $data['run'] );
		if ( ! $run || 'running' !== $run['status'] || (int) $run['user_id'] !== $data['uid']
			|| (int) $run['conversation_id'] !== $data['conv'] || ! hash_equals( (string) $run['token_jti'], $data['jti'] ) ) {
			return false;
		}
		self::$context = array(
			'uid'  => $data['uid'],
			'run'  => $data['run'],
			'conv' => $data['conv'],
		);
		return $data['uid'];
	}

	/** @return array{uid:int,run:int,conv:int}|null */
	public static function context(): ?array {
		return self::$context;
	}

	/** Nur für Tests. */
	public static function set_context( ?array $context ): void {
		self::$context = $context;
	}
}
