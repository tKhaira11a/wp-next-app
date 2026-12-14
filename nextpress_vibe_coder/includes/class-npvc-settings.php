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
 * Provider-Einstellungen (nur manage_options).
 *
 * - npvc_settings: Provider-Typ, Basis-URL, Modell, Vision-Modell (klar, autoload aus)
 * - npvc_api_key:  API-Key, verschlüsselt (NPVC_Crypto), autoload aus
 * - npvc_api_key_hint: letzte 4 Zeichen für die Anzeige „••••1234“
 *
 * Der Key verlässt WordPress nur entschlüsselt im HMAC-signierten Request an den vibe-agent.
 * Er wird nie per REST, wp_localize_script oder in Fehlermeldungen ausgeliefert.
 */
final class NPVC_Settings {

	const OPTION      = 'npvc_settings';
	const OPTION_KEY  = 'npvc_api_key';
	const OPTION_HINT = 'npvc_api_key_hint';
	const GROUP       = 'npvc_settings_group';

	const PROVIDER_TYPES = array( 'openai-compatible', 'anthropic' );

	/** Thinking/Reasoning: auto = Modell-Standard, on/off = explizit (nur OpenAI-kompatibel wirksam). */

	const THINKING_MODES = array( 'auto', 'on', 'off' );

	public static function init(): void {
		add_action( 'admin_init', array( __CLASS__, 'register' ) );
		// Klartext-Key darf nie in einem Options-Cache oder Autoload-Bündel landen.
		add_filter( 'pre_update_option_' . self::OPTION_KEY, array( __CLASS__, 'guard_key_option' ), 10, 1 );
	}

	public static function register(): void {
		register_setting(
			self::GROUP,
			self::OPTION,
			array(
				'type'              => 'array',
				'sanitize_callback' => array( __CLASS__, 'sanitize' ),
				'show_in_rest'      => false,
				'default'           => self::defaults(),
			)
		);
	}

	/** @return array{provider_type:string,base_url:string,model:string,vision_model:string,thinking:string} */
	public static function defaults(): array {
		return array(
			'provider_type' => 'openai-compatible',
			'base_url'      => '',
			'model'         => '',
			'vision_model'  => '',
			'thinking'      => 'auto',
		);
	}

	/** @return array{provider_type:string,base_url:string,model:string,vision_model:string,thinking:string} */
	public static function get(): array {
		$stored = get_option( self::OPTION, array() );
		return array_merge( self::defaults(), array_intersect_key( is_array( $stored ) ? $stored : array(), self::defaults() ) );
	}

	/**
	 * Sanitize-Callback des Formulars. Das Feld api_key wird hier abgefangen, verschlüsselt
	 * separat gespeichert und aus dem Klartext-Array entfernt.
	 *
	 * @param mixed $input Formulardaten.
	 * @return array
	 */
	public static function sanitize( $input ): array {
		$input = is_array( $input ) ? $input : array();
		$clean = self::sanitize_fields( $input );
		if ( is_wp_error( $clean ) ) {
			add_settings_error( self::OPTION, $clean->get_error_code(), $clean->get_error_message() );
			return self::get();
		}

		if ( ! empty( $input['api_key_clear'] ) ) {
			self::clear_api_key();
		} elseif ( isset( $input['api_key'] ) && '' !== trim( (string) $input['api_key'] ) ) {
			$stored = self::store_api_key( trim( (string) wp_unslash( $input['api_key'] ) ) );
			if ( is_wp_error( $stored ) ) {
				add_settings_error( self::OPTION, $stored->get_error_code(), $stored->get_error_message() );
			}
		}
		return $clean;
	}

	/**
	 * Gemeinsame Validierung für Formular und Verbindungstest.
	 *
	 * @param array $input Rohdaten.
	 * @return array|WP_Error
	 */
	public static function sanitize_fields( array $input ) {
		$type = isset( $input['provider_type'] ) ? sanitize_key( (string) $input['provider_type'] ) : '';
		if ( ! in_array( $type, self::PROVIDER_TYPES, true ) ) {
			return new WP_Error( 'npvc_bad_provider', __( 'Unbekannter Provider-Typ.', 'nextpress-vibe-coder' ) );
		}

		$base_url = isset( $input['base_url'] ) ? trim( (string) wp_unslash( $input['base_url'] ) ) : '';
		if ( '' !== $base_url ) {
			// Bewusst kein wp_http_validate_url(): lokale Provider (Ollama auf dem Host) sind private Adressen.
			$parts = wp_parse_url( $base_url );
			if ( ! $parts || empty( $parts['host'] ) || ! in_array( strtolower( $parts['scheme'] ?? '' ), array( 'http', 'https' ), true ) || isset( $parts['user'] ) || isset( $parts['pass'] ) ) {
				return new WP_Error( 'npvc_bad_url', __( 'Die Basis-URL muss mit http:// oder https:// beginnen und darf keine Zugangsdaten enthalten.', 'nextpress-vibe-coder' ) );
			}
			$base_url = esc_url_raw( $base_url, array( 'http', 'https' ) );
		} elseif ( 'openai-compatible' === $type ) {
			return new WP_Error( 'npvc_missing_url', __( 'Für OpenAI-kompatible Provider ist eine Basis-URL nötig (z. B. https://api.openai.com/v1).', 'nextpress-vibe-coder' ) );
		}

		$model        = self::sanitize_model( $input['model'] ?? '' );
		$vision_model = self::sanitize_model( $input['vision_model'] ?? '' );
		if ( '' === $model ) {
			return new WP_Error( 'npvc_missing_model', __( 'Bitte ein Modell angeben.', 'nextpress-vibe-coder' ) );
		}

		$thinking = sanitize_key( (string) ( $input['thinking'] ?? 'auto' ) );
		if ( ! in_array( $thinking, self::THINKING_MODES, true ) ) {
			$thinking = 'auto';
		}

		return array(
			'provider_type' => $type,
			'base_url'      => $base_url,
			'model'         => $model,
			'vision_model'  => $vision_model,
			'thinking'      => $thinking,
		);
	}

	private static function sanitize_model( $value ): string {
		// Modellnamen enthalten u. a. ":", "/", "." und "@" (z. B. "llama3.1:8b", "openai/gpt-x").
		$value = preg_replace( '/[^A-Za-z0-9._:\/@-]/', '', (string) $value );
		return substr( (string) $value, 0, 200 );
	}

	/** @return true|WP_Error */
	public static function store_api_key( string $key ) {
		if ( strlen( $key ) > 1000 || preg_match( '/\s/', $key ) ) {
			return new WP_Error( 'npvc_bad_key', __( 'Der API-Key hat ein ungültiges Format.', 'nextpress-vibe-coder' ) );
		}
		$encrypted = NPVC_Crypto::encrypt( $key );
		if ( is_wp_error( $encrypted ) ) {
			return $encrypted;
		}
		update_option( self::OPTION_KEY, $encrypted, false );
		update_option( self::OPTION_HINT, strlen( $key ) >= 8 ? substr( $key, -4 ) : '', false );
		return true;
	}

	public static function clear_api_key(): void {
		delete_option( self::OPTION_KEY );
		delete_option( self::OPTION_HINT );
	}

	public static function has_api_key(): bool {
		return '' !== (string) get_option( self::OPTION_KEY, '' );
	}

	public static function api_key_hint(): string {
		return (string) get_option( self::OPTION_HINT, '' );
	}

	/**
	 * Entschlüsselter Key, nur für den Aufruf des Agents. Nicht cachen, nicht ausgeben.
	 *
	 * @return string|WP_Error Leerer String, wenn keiner gesetzt ist.
	 */
	public static function api_key() {
		$stored = (string) get_option( self::OPTION_KEY, '' );
		return '' === $stored ? '' : NPVC_Crypto::decrypt( $stored );
	}

	/**
	 * Verhindert, dass versehentlich ein Klartext-Key in npvc_api_key geschrieben wird.
	 *
	 * @param mixed $value Neuer Wert.
	 * @return mixed
	 */
	public static function guard_key_option( $value ) {
		if ( '' !== $value && ! ( is_string( $value ) && str_starts_with( $value, NPVC_Crypto::PREFIX ) ) ) {
			return get_option( self::OPTION_KEY, '' );
		}
		return $value;
	}

	/**
	 * Provider-Konfiguration im Format des Agents (camelCase).
	 *
	 * @param array  $fields  Validierte Felder (sanitize_fields).
	 * @param string $api_key Klartext-Key oder ''.
	 */
	public static function to_agent_config( array $fields, string $api_key ): array {
		$config = array(
			'type'    => $fields['provider_type'],
			'baseUrl' => $fields['base_url'],
			'model'   => $fields['model'],
		);
		if ( '' !== $fields['vision_model'] ) {
			$config['visionModel'] = $fields['vision_model'];
		}
		if ( in_array( $fields['thinking'] ?? 'auto', array( 'on', 'off' ), true ) ) {
			$config['thinking'] = $fields['thinking'];
		}
		if ( '' !== $api_key ) {
			$config['apiKey'] = $api_key;
		}
		return $config;
	}
}
