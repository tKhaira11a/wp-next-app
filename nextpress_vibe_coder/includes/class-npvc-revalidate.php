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
 * Ein Revalidate-Aufruf an Next.js nach dem Übernehmen/Rückgängigmachen (statt einem pro Post).
 * Gleiches Protokoll wie headless_revalidate() im Theme.
 */
final class NPVC_Revalidate {

	public static function url(): string {
		foreach ( array( 'HEADLESS_INTERNAL_URL', 'HEADLESS_URL' ) as $name ) {
			if ( defined( $name ) && constant( $name ) ) {
				return rtrim( (string) constant( $name ), '/' );
			}
		}
		return '';
	}

	public static function now(): bool {
		$url = self::url();
		if ( '' === $url || ! defined( 'HEADLESS_SECRET' ) ) {
			return false;
		}
		$response = wp_remote_request(
			$url . '/api/revalidate/',
			array(
				'method'  => 'PUT',
				'timeout' => 10,
				'body'    => (string) wp_json_encode( array( 'tags' => array( 'wordpress' ) ) ),
				'headers' => array(
					'X-Headless-Secret-Key' => HEADLESS_SECRET,
					'Content-Type'          => 'application/json',
				),
			)
		);
		if ( is_wp_error( $response ) ) {
			error_log( 'NextPress Vibe-Coder: Revalidate fehlgeschlagen: ' . $response->get_error_code() ); // phpcs:ignore
			return false;
		}
		return wp_remote_retrieve_response_code( $response ) < 300;
	}
}
