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
 * Infrastruktur-Konfiguration aus wp-config.php (von setup-wordpress.sh gesetzt) mit
 * Fallback auf Umgebungsvariablen des Containers. Nie aus der Datenbank: diese Werte
 * sind Secrets bzw. interne Adressen.
 */
final class NPVC_Config {

	/** 32 Byte, base64. Schlüssel für die API-Key-Verschlüsselung. */
	public static function enc_key(): string {
		return self::get( 'NEXTPRESS_VIBE_ENC_KEY' );
	}

	/** Interne URL des vibe-agent, z. B. http://vibe-agent:7070 */
	public static function agent_url(): string {
		return rtrim( self::get( 'NEXTPRESS_VIBE_AGENT_URL' ), '/' );
	}

	/** HMAC-Secret für WP → vibe-agent. */
	public static function agent_secret(): string {
		return self::get( 'NEXTPRESS_VIBE_AGENT_SECRET' );
	}

	/**
	 * Hostname, unter dem Next.js WordPress im Docker-Netz erreicht (ohne Port).
	 * Default: Containername aus docker-compose.yml.
	 */
	public static function internal_wp_host(): string {
		$host = self::get( 'NEXTPRESS_INTERNAL_WP_HOST' );
		return strtolower( '' !== $host ? $host : 'wp-next-wordpress' );
	}

	/** Basis-URL, unter der der Agent WordPress im Docker-Netz erreicht. */
	public static function internal_wp_url(): string {
		$url = self::get( 'NEXTPRESS_INTERNAL_WP_URL' );
		return rtrim( '' !== $url ? $url : 'http://' . self::internal_wp_host(), '/' );
	}

	private static function get( string $name ): string {
		if ( defined( $name ) ) {
			return (string) constant( $name );
		}
		$value = getenv( $name );
		return false === $value ? '' : (string) $value;
	}
}
