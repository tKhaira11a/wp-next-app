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
 * Symmetrische Verschlüsselung mit libsodium (XSalsa20-Poly1305, secretbox).
 * Format: "v1:" . base64( nonce ‖ ciphertext ). Schlüssel: NEXTPRESS_VIBE_ENC_KEY (32 Byte, base64).
 */
final class NPVC_Crypto {

	const PREFIX = 'v1:';

	public static function available(): bool {
		return null !== self::key();
	}

	/** @return string|WP_Error */
	public static function encrypt( string $plain ) {
		$key = self::key();
		if ( null === $key ) {
			return new WP_Error( 'npvc_no_key', __( 'NEXTPRESS_VIBE_ENC_KEY fehlt oder ist ungültig.', 'nextpress-vibe-coder' ) );
		}
		$nonce  = random_bytes( SODIUM_CRYPTO_SECRETBOX_NONCEBYTES );
		$cipher = sodium_crypto_secretbox( $plain, $nonce, $key );
		sodium_memzero( $key );
		return self::PREFIX . base64_encode( $nonce . $cipher ); // phpcs:ignore WordPress.PHP.DiscouragedPHPFunctions.obfuscation_base64_encode
	}

	/** @return string|WP_Error */
	public static function decrypt( string $stored ) {
		$key = self::key();
		if ( null === $key ) {
			return new WP_Error( 'npvc_no_key', __( 'NEXTPRESS_VIBE_ENC_KEY fehlt oder ist ungültig.', 'nextpress-vibe-coder' ) );
		}
		if ( ! str_starts_with( $stored, self::PREFIX ) ) {
			return new WP_Error( 'npvc_bad_format', __( 'Gespeicherter Wert hat ein unbekanntes Format.', 'nextpress-vibe-coder' ) );
		}
		$raw = base64_decode( substr( $stored, strlen( self::PREFIX ) ), true ); // phpcs:ignore WordPress.PHP.DiscouragedPHPFunctions.obfuscation_base64_decode
		if ( false === $raw || strlen( $raw ) <= SODIUM_CRYPTO_SECRETBOX_NONCEBYTES + SODIUM_CRYPTO_SECRETBOX_MACBYTES ) {
			return new WP_Error( 'npvc_bad_format', __( 'Gespeicherter Wert ist beschädigt.', 'nextpress-vibe-coder' ) );
		}
		$nonce  = substr( $raw, 0, SODIUM_CRYPTO_SECRETBOX_NONCEBYTES );
		$cipher = substr( $raw, SODIUM_CRYPTO_SECRETBOX_NONCEBYTES );
		$plain  = sodium_crypto_secretbox_open( $cipher, $nonce, $key );
		sodium_memzero( $key );
		if ( false === $plain ) {
			// Typisch nach Schlüsselwechsel: Key muss neu eingegeben werden.
			return new WP_Error( 'npvc_decrypt_failed', __( 'Entschlüsselung fehlgeschlagen. Wurde NEXTPRESS_VIBE_ENC_KEY geändert? Bitte den API-Key neu eingeben.', 'nextpress-vibe-coder' ) );
		}
		return $plain;
	}

	private static function key(): ?string {
		$encoded = NPVC_Config::enc_key();
		if ( '' === $encoded ) {
			return null;
		}
		$key = base64_decode( $encoded, true ); // phpcs:ignore WordPress.PHP.DiscouragedPHPFunctions.obfuscation_base64_decode
		return ( false !== $key && SODIUM_CRYPTO_SECRETBOX_KEYBYTES === strlen( $key ) ) ? $key : null;
	}
}
