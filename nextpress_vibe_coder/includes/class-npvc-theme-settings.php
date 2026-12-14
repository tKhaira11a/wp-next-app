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
 * Design-Tokens zur Laufzeit (E-4): Farbpalette und Schriftgrößen als Option.
 *
 * - Startwert: theme-defaults.json (Kopie aus wp-next-app/src/config/theme.json).
 * - Editor: dieselben Werte über wp_theme_json_data_theme (Farb-/Größenauswahl im Gutenberg).
 * - Next.js: GraphQL-Feld nextpressThemeSettings (JSON), Cache-Tag "wordpress".
 * - Änderungen nur über Changesets (Ability theme-set).
 */
final class NPVC_Theme_Settings {

	const OPTION = 'nextpress_theme_settings';

	public static function init(): void {
		add_filter( 'wp_theme_json_data_theme', array( __CLASS__, 'editor_settings' ) );
		add_action( 'graphql_register_types', array( __CLASS__, 'graphql' ) );
	}

	public static function defaults(): array {
		$file = NPVC_DIR . '/theme-defaults.json';
		$data = is_readable( $file ) ? json_decode( (string) file_get_contents( $file ), true ) : null;
		return is_array( $data ) ? $data : array( 'palette' => array(), 'fontSizes' => array() );
	}

	public static function get(): array {
		$value = get_option( self::OPTION, null );
		return is_array( $value ) ? $value : self::defaults();
	}

	public static function save( array $settings ): void {
		update_option( self::OPTION, $settings, true );
	}

	/**
	 * @return array|WP_Error Bereinigte Einstellungen.
	 */
	public static function validate( $settings ) {
		if ( ! is_array( $settings ) ) {
			return new WP_Error( 'npvc_theme_invalid', 'Objekt mit palette und fontSizes erwartet.' );
		}
		$out = array( 'palette' => array(), 'fontSizes' => array() );
		$map = array(
			'palette'   => array( 'color', '/^(#[0-9a-fA-F]{3,8}|(rgb|rgba|hsl|hsla)\([0-9.,%\s\/]+\))$/' ),
			'fontSizes' => array( 'size', '/^([0-9]*\.?[0-9]+(px|rem|em|%|vw|vh)|clamp\([0-9a-z.,%+\-*\s()]+\))$/' ),
		);
		foreach ( $map as $list => list( $value_key, $pattern ) ) {
			$items = $settings[ $list ] ?? array();
			if ( ! is_array( $items ) || count( $items ) > 40 ) {
				return new WP_Error( 'npvc_theme_invalid', "$list: Liste mit höchstens 40 Einträgen erwartet." );
			}
			$seen = array();
			foreach ( array_values( $items ) as $i => $item ) {
				$slug  = is_array( $item ) ? (string) ( $item['slug'] ?? '' ) : '';
				$name  = is_array( $item ) ? (string) ( $item['name'] ?? '' ) : '';
				$value = is_array( $item ) ? trim( (string) ( $item[ $value_key ] ?? '' ) ) : '';
				if ( ! preg_match( '/^[a-z0-9-]{1,40}$/', $slug ) || isset( $seen[ $slug ] ) ) {
					return new WP_Error( 'npvc_theme_invalid', "$list[$i].slug: Kleinbuchstaben, Ziffern, Bindestriche, eindeutig." );
				}
				if ( ! preg_match( $pattern, $value ) ) {
					return new WP_Error( 'npvc_theme_invalid', "$list[$i].$value_key: ungültiger Wert \"$value\"." );
				}
				$seen[ $slug ]  = true;
				$out[ $list ][] = array(
					'name'     => '' !== $name ? mb_substr( sanitize_text_field( $name ), 0, 60 ) : $slug,
					'slug'     => $slug,
					$value_key => $value,
				);
			}
		}
		return $out;
	}

	/** @param WP_Theme_JSON_Data $theme_json */
	public static function editor_settings( $theme_json ) {
		$settings = get_option( self::OPTION, null );
		if ( ! is_array( $settings ) || ! method_exists( $theme_json, 'update_with' ) ) {
			return $theme_json;
		}
		return $theme_json->update_with(
			array(
				'version'  => 3,
				'settings' => array(
					'color'      => array( 'palette' => $settings['palette'] ),
					'typography' => array( 'fontSizes' => $settings['fontSizes'] ),
				),
			)
		);
	}

	public static function graphql(): void {
		if ( ! function_exists( 'register_graphql_field' ) ) {
			return;
		}
		register_graphql_field(
			'RootQuery',
			'nextpressThemeSettings',
			array(
				'type'        => 'String',
				'description' => 'Design-Tokens (JSON: palette, fontSizes) aus dem NextPress Vibe-Coder.',
				'resolve'     => static function () {
					return (string) wp_json_encode( self::get() );
				},
			)
		);
	}

	/** Lesbare Unterschiede für die Changeset-Zusammenfassung. @return array<int,string> */
	public static function diff( array $before, array $after ): array {
		$lines = array();
		foreach ( array( 'palette' => 'color', 'fontSizes' => 'size' ) as $list => $key ) {
			$old = array_column( (array) ( $before[ $list ] ?? array() ), $key, 'slug' );
			$new = array_column( (array) ( $after[ $list ] ?? array() ), $key, 'slug' );
			foreach ( $new as $slug => $value ) {
				if ( ! isset( $old[ $slug ] ) ) {
					$lines[] = "+ $slug: $value";
				} elseif ( $old[ $slug ] !== $value ) {
					$lines[] = "$slug: {$old[ $slug ]} → $value";
				}
			}
			foreach ( array_diff_key( $old, $new ) as $slug => $value ) {
				$lines[] = "− $slug";
			}
		}
		return $lines;
	}
}
