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
 * HMAC-signierte Aufrufe an den internen vibe-agent.
 * Gegenstück: services/vibe-agent/src/hmac.ts (gleicher kanonischer String).
 */
final class NPVC_Agent_Client {

	public static function configured(): bool {
		return '' !== NPVC_Config::agent_url() && strlen( NPVC_Config::agent_secret() ) >= 32;
	}

	public static function canonical( string $timestamp, string $nonce, string $method, string $path, string $body ): string {
		return implode( "\n", array( $timestamp, $nonce, strtoupper( $method ), $path, hash( 'sha256', $body ) ) );
	}

	public static function sign( string $secret, string $canonical ): string {
		return hash_hmac( 'sha256', $canonical, $secret );
	}

	/**
	 * @param string     $method  HTTP-Methode.
	 * @param string     $path    Pfad inkl. Query, beginnend mit "/".
	 * @param array|null $payload JSON-Body.
	 * @param int        $timeout Sekunden.
	 * @return array{status:int,body:array}|WP_Error
	 */
	public static function request( string $method, string $path, ?array $payload = null, int $timeout = 30 ) {
		if ( ! self::configured() ) {
			return new WP_Error( 'npvc_agent_not_configured', __( 'Der vibe-agent ist nicht konfiguriert (NEXTPRESS_VIBE_AGENT_URL / NEXTPRESS_VIBE_AGENT_SECRET).', 'nextpress-vibe-coder' ) );
		}
		$body      = null === $payload ? '' : (string) wp_json_encode( $payload );
		$timestamp = (string) time();
		$nonce     = bin2hex( random_bytes( 16 ) );
		$signature = self::sign( NPVC_Config::agent_secret(), self::canonical( $timestamp, $nonce, $method, $path, $body ) );

		$response = wp_remote_request(
			NPVC_Config::agent_url() . $path,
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
		// Body enthält ggf. den API-Key: sofort freigeben, nie loggen.
		unset( $body, $payload );

		if ( is_wp_error( $response ) ) {
			// Nur den Fehlercode weitergeben; die Meldung von cURL ist harmlos, aber unnötig technisch.
			return new WP_Error( 'npvc_agent_unreachable', __( 'Der vibe-agent ist nicht erreichbar.', 'nextpress-vibe-coder' ) );
		}
		$status  = (int) wp_remote_retrieve_response_code( $response );
		if ( $status >= 500 ) {
			return new WP_Error( 'npvc_agent_error', __( 'Der vibe-agent hat einen Fehler gemeldet.', 'nextpress-vibe-coder' ) );
		}
		$decoded = json_decode( (string) wp_remote_retrieve_body( $response ), true );
		return array(
			'status' => $status,
			'body'   => is_array( $decoded ) ? $decoded : array(),
		);
	}

	/**
	 * GET mit gestreamter Antwort (SSE). Jeder Datenblock geht sofort an $on_chunk.
	 * cURL direkt, weil die WP-HTTP-API keine Antworten streamt.
	 */
	public static function stream( string $path, callable $on_chunk, int $timeout = 300 ): bool {
		if ( ! self::configured() || ! function_exists( 'curl_init' ) ) {
			return false;
		}
		$timestamp = (string) time();
		$nonce     = bin2hex( random_bytes( 16 ) );
		$signature = self::sign( NPVC_Config::agent_secret(), self::canonical( $timestamp, $nonce, 'GET', $path, '' ) );
		$ch        = curl_init( NPVC_Config::agent_url() . $path );
		curl_setopt_array(
			$ch,
			array(
				CURLOPT_HTTPHEADER     => array(
					'Accept: text/event-stream',
					'X-Npvc-Timestamp: ' . $timestamp,
					'X-Npvc-Nonce: ' . $nonce,
					'X-Npvc-Signature: ' . $signature,
				),
				CURLOPT_FOLLOWLOCATION => false,
				CURLOPT_CONNECTTIMEOUT => 5,
				CURLOPT_TIMEOUT        => $timeout,
				CURLOPT_WRITEFUNCTION  => static function ( $handle, $data ) use ( $on_chunk ) {
					if ( connection_aborted() ) {
						return 0; // Browser weg: Verbindung zum Agent schließen.
					}
					$on_chunk( (string) $data );
					return strlen( $data );
				},
			)
		);
		$ok = curl_exec( $ch );
		curl_close( $ch );
		return false !== $ok;
	}
}
