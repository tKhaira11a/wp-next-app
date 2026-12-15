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
 * HMAC zwischen WordPress und dem vibe-builder (ADR-4), gleiches Schema wie beim vibe-agent:
 * kanonischer String = timestamp, nonce, METHODE, Pfad, sha256(Body).
 *  - WP → Builder: request() (Analyse, Validierung, Status).
 *  - Builder → WP: verify() für die internen REST-Routen; signiert ist die REST-Route
 *    (z. B. /nextpress-vibe/v1/internal/builder/claim), Nonces werden 10 Minuten gesperrt.
 */
final class NPVC_Builder_Client {

	const MAX_SKEW = 300;

	public static function configured(): bool {
		return '' !== NPVC_Config::builder_url() && strlen( NPVC_Config::builder_secret() ) >= 32;
	}

	/**
	 * @return array{status:int,body:array}|WP_Error
	 */
	public static function request( string $method, string $path, ?array $payload = null, int $timeout = 60 ) {
		if ( ! self::configured() ) {
			return new WP_Error( 'npvc_builder_not_configured', __( 'Der vibe-builder ist nicht eingerichtet (NEXTPRESS_VIBE_BUILDER_URL / NEXTPRESS_VIBE_BUILDER_SECRET).', 'nextpress-vibe-coder' ), array( 'status' => 503 ) );
		}
		$body      = null === $payload ? '' : (string) wp_json_encode( $payload );
		$timestamp = (string) time();
		$nonce     = bin2hex( random_bytes( 16 ) );
		$signature = NPVC_Agent_Client::sign( NPVC_Config::builder_secret(), NPVC_Agent_Client::canonical( $timestamp, $nonce, $method, $path, $body ) );
		$response  = wp_remote_request(
			NPVC_Config::builder_url() . $path,
			array(
				'method'      => strtoupper( $method ),
				'timeout'     => $timeout,
				'redirection' => 0,
				'headers'     => array(
					'Content-Type'     => 'application/json',
					'X-Npvc-Timestamp' => $timestamp,
					'X-Npvc-Nonce'     => $nonce,
					'X-Npvc-Signature' => $signature,
				),
				'body'        => '' === $body ? null : $body,
			)
		);
		if ( is_wp_error( $response ) ) {
			return new WP_Error( 'npvc_builder_unreachable', __( 'Der vibe-builder ist nicht erreichbar.', 'nextpress-vibe-coder' ), array( 'status' => 503 ) );
		}
		$status  = (int) wp_remote_retrieve_response_code( $response );
		$decoded = json_decode( (string) wp_remote_retrieve_body( $response ), true );
		if ( $status >= 500 ) {
			return new WP_Error( 'npvc_builder_error', __( 'Der vibe-builder hat einen Fehler gemeldet.', 'nextpress-vibe-coder' ), array( 'status' => 502 ) );
		}
		return array(
			'status' => $status,
			'body'   => is_array( $decoded ) ? $decoded : array(),
		);
	}

	/** Prüft eine Anfrage des Builders (Signatur, Zeitfenster, Nonce einmalig). */
	public static function verify( WP_REST_Request $request ): bool {
		$secret = NPVC_Config::builder_secret();
		if ( strlen( $secret ) < 32 ) {
			return false;
		}
		$timestamp = (string) $request->get_header( 'x_npvc_timestamp' );
		$nonce     = (string) $request->get_header( 'x_npvc_nonce' );
		$signature = (string) $request->get_header( 'x_npvc_signature' );
		if ( ! ctype_digit( $timestamp ) || abs( time() - (int) $timestamp ) > self::MAX_SKEW ) {
			return false;
		}
		if ( ! preg_match( '/^[a-f0-9]{32}$/', $nonce ) || ! preg_match( '/^[a-f0-9]{64}$/', $signature ) ) {
			return false;
		}
		$expected = NPVC_Agent_Client::sign( $secret, NPVC_Agent_Client::canonical( $timestamp, $nonce, $request->get_method(), $request->get_route(), (string) $request->get_body() ) );
		if ( ! hash_equals( $expected, $signature ) ) {
			return false;
		}
		// Replay-Schutz: add_option schlägt fehl, wenn die Nonce schon benutzt wurde (atomar per UNIQUE-Key).
		$key = 'npvc_bn_' . $nonce;
		if ( ! add_option( $key, time(), '', false ) ) {
			return false;
		}
		self::gc_nonces();
		return true;
	}

	/** Abgelaufene Nonces gelegentlich löschen. */
	private static function gc_nonces(): void {
		if ( wp_rand( 1, 50 ) !== 1 ) {
			return;
		}
		global $wpdb;
		$wpdb->query( // phpcs:ignore
			$wpdb->prepare( "DELETE FROM {$wpdb->options} WHERE option_name LIKE %s AND option_value < %d", $wpdb->esc_like( 'npvc_bn_' ) . '%', time() - 2 * self::MAX_SKEW )
		);
	}
}
