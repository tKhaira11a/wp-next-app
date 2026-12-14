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
 * REST-Endpunkte unter /nextpress-vibe/v1 (M2: Verbindungstest).
 */
final class NPVC_Rest {

	const NS = 'nextpress-vibe/v1';

	public static function init(): void {
		add_action( 'rest_api_init', array( __CLASS__, 'routes' ) );
	}

	public static function routes(): void {
		register_rest_route(
			self::NS,
			'/settings/test',
			array(
				'methods'             => 'POST',
				'callback'            => array( __CLASS__, 'test_connection' ),
				'permission_callback' => static fn() => current_user_can( 'manage_options' ),
				'args'                => array(
					'provider_type' => array( 'type' => 'string', 'required' => true ),
					'base_url'      => array( 'type' => 'string', 'default' => '' ),
					'model'         => array( 'type' => 'string', 'required' => true ),
					'vision_model'  => array( 'type' => 'string', 'default' => '' ),
					'thinking'      => array( 'type' => 'string', 'default' => 'auto' ),
					'api_key'       => array( 'type' => 'string', 'default' => '' ),
				),
			)
		);
	}

	/**
	 * Testet die (ggf. noch ungespeicherten) Formularwerte über den vibe-agent.
	 *
	 * Sicherheit: Der gespeicherte Key wird nur mitgeschickt, wenn Provider-Typ und Basis-URL
	 * den gespeicherten Werten entsprechen. Sonst könnte ein Test den Key an einen beliebigen
	 * Host schicken, ohne dass die Einstellung je gespeichert wurde.
	 */
	public static function test_connection( WP_REST_Request $request ) {
		$throttle = 'npvc_test_' . get_current_user_id();
		if ( get_transient( $throttle ) ) {
			return new WP_Error( 'npvc_throttled', __( 'Bitte einen Moment warten, bevor du erneut testest.', 'nextpress-vibe-coder' ), array( 'status' => 429 ) );
		}
		set_transient( $throttle, 1, 5 );

		$fields = NPVC_Settings::sanitize_fields( $request->get_params() );
		if ( is_wp_error( $fields ) ) {
			$fields->add_data( array( 'status' => 400 ) );
			return $fields;
		}

		$typed_key = trim( (string) $request->get_param( 'api_key' ) );
		$key_used  = 'typed';
		$api_key   = $typed_key;
		if ( '' === $api_key ) {
			$saved = NPVC_Settings::get();
			if ( NPVC_Settings::has_api_key() && $saved['provider_type'] === $fields['provider_type'] && $saved['base_url'] === $fields['base_url'] ) {
				$api_key = NPVC_Settings::api_key();
				if ( is_wp_error( $api_key ) ) {
					$api_key->add_data( array( 'status' => 500 ) );
					return $api_key;
				}
				$key_used = 'stored';
			} else {
				$key_used = NPVC_Settings::has_api_key() ? 'withheld' : 'none';
			}
		}

		// Lokale Modelle laden beim ersten Aufruf (Kaltstart); der Agent begrenzt selbst.
		@set_time_limit( 0 ); // phpcs:ignore
		$response = NPVC_Agent_Client::request(
			'POST',
			'/v1/provider/test',
			array( 'provider' => NPVC_Settings::to_agent_config( $fields, $api_key ) ),
			NPVC_Config::test_timeout() * 2 + 60
		);
		if ( is_wp_error( $response ) ) {
			$response->add_data( array( 'status' => 502 ) );
			return $response;
		}
		if ( 200 !== $response['status'] ) {
			$message = 400 === $response['status'] && isset( $response['body']['message'] )
				? self::scrub( (string) $response['body']['message'], $api_key )
				: __( 'Der vibe-agent hat die Anfrage abgelehnt.', 'nextpress-vibe-coder' );
			return new WP_Error( 'npvc_agent_error', $message, array( 'status' => 502 ) );
		}

		$body = $response['body'];
		return rest_ensure_response(
			array(
				'ok'          => ! empty( $body['ok'] ),
				'latencyMs'   => (int) ( $body['latencyMs'] ?? 0 ),
				// Modell war nicht geladen: die Latenz enthält den Ladevorgang.
				'coldStart'   => ! empty( $body['coldStart'] ),
				'keyUsed'     => $key_used,
				'toolCalling' => self::describe( $body['toolCalling'] ?? array(), 'tool', $api_key ),
				'vision'      => isset( $body['vision'] ) && is_array( $body['vision'] ) ? self::describe( $body['vision'], 'vision', $api_key ) : null,
			)
		);
	}

	/**
	 * Übersetzt den Ergebnis-Code des Agents in eine verständliche Meldung.
	 *
	 * @param array  $check   CheckResult des Agents.
	 * @param string $kind    tool|vision.
	 * @param string $api_key Zum Ausfiltern aus Provider-Texten.
	 */
	private static function describe( array $check, string $kind, string $api_key ): array {
		$code   = (string) ( $check['code'] ?? 'provider_error' );
		$detail = self::scrub( (string) ( $check['detail'] ?? '' ), $api_key );

		switch ( $code ) {
			case 'ok':
				$message = 'tool' === $kind
					? __( 'Tool-Calling funktioniert.', 'nextpress-vibe-coder' )
					: __( 'Bild-Input funktioniert.', 'nextpress-vibe-coder' );
				break;
			case 'tool_calling_unsupported':
				$message = __( 'Das Modell unterstützt kein Tool-Calling. Bitte ein anderes Modell wählen.', 'nextpress-vibe-coder' );
				break;
			case 'vision_unsupported':
				$message = __( 'Das Modell akzeptiert keine Bilder. Bitte ein Vision-Modell eintragen.', 'nextpress-vibe-coder' );
				break;
			case 'cold_start':
				$message = __( 'Der Server ist erreichbar und das Modell vorhanden, hat aber noch nicht geantwortet. Vermutlich wird es gerade geladen (Kaltstart, bei großen Modellen einige Minuten). Bitte in ein bis zwei Minuten erneut testen.', 'nextpress-vibe-coder' );
				break;
			case 'vision_unclear':
				$message = __( 'Das Bild wurde angenommen, aber nicht sicher erkannt. Für Screenshots als Design-Vorlage besser ein stärkeres Vision-Modell eintragen.', 'nextpress-vibe-coder' );
				break;
			default:
				$message = self::provider_error_message( (string) ( $check['errorCode'] ?? 'unknown' ) );
		}

		return array(
			'ok'      => ! empty( $check['ok'] ),
			'code'    => $code,
			'model'   => sanitize_text_field( (string) ( $check['model'] ?? '' ) ),
			'message' => $message,
			'detail'  => $detail,
		);
	}

	private static function provider_error_message( string $error_code ): string {
		switch ( $error_code ) {
			case 'auth':
				return __( 'Der API-Key ist ungültig oder hat keine Berechtigung.', 'nextpress-vibe-coder' );
			case 'not_found':
				return __( 'Modell oder Endpunkt nicht gefunden. Bitte Basis-URL und Modellnamen prüfen.', 'nextpress-vibe-coder' );
			case 'rate_limit':
				return __( 'Rate-Limit des Providers erreicht. Bitte später erneut versuchen.', 'nextpress-vibe-coder' );
			case 'network':
				return __( 'Provider nicht erreichbar. Bitte die Basis-URL prüfen (aus dem Container heraus: host.docker.internal statt localhost).', 'nextpress-vibe-coder' );
			case 'timeout':
				return __( 'Zeitüberschreitung beim Provider.', 'nextpress-vibe-coder' );
			case 'server':
				return __( 'Der Provider meldet einen Serverfehler.', 'nextpress-vibe-coder' );
			case 'bad_request':
				return __( 'Der Provider hat die Anfrage abgelehnt.', 'nextpress-vibe-coder' );
			default:
				return __( 'Unbekannter Fehler beim Provider.', 'nextpress-vibe-coder' );
		}
	}

	/** Entfernt den Key aus Provider-Texten (zweite Sicherung nach der Redaction im Agent). */
	private static function scrub( string $text, string $api_key ): string {
		if ( strlen( $api_key ) >= 6 ) {
			$text = str_replace( $api_key, '••••', $text );
		}
		return sanitize_text_field( substr( $text, 0, 300 ) );
	}
}
