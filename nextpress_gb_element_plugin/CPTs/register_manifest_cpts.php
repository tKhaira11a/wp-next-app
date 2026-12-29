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

/**
 * Registriert CPTs, GraphQL-Felder und Blöcke aller Manifest-Komponenten
 * aus der generierten Registry (zusätzlich zu cpt_dictionary.php).
 */

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

require_once __DIR__ . '/register_new_cpt.php';
require_once dirname( __DIR__ ) . '/includes/class-nextpress-component-registry.php';

add_action(
	'init',
	function () {
		$registry = NextPress_Component_Registry::instance();
		foreach ( array_merge( $registry->all(), $registry->staged() ) as $component ) {
			$cpt = $component['cpt'];
			nextpress_register_block_cpt(
				$cpt['slug'],
				$cpt['label'],
				$cpt['graphqlSingleName'],
				$cpt['graphqlPluralName'],
				$component['meta']
			);
		}
		foreach ( $registry->all() as $component ) {
			$block_dir = $registry->block_dir( $component );
			if ( ! file_exists( $block_dir . '/block.json' ) ) {
				error_log( 'NextPress: Block-Build fehlt für ' . $component['blockName'] . ' (' . $block_dir . ')' );
				continue;
			}
			if ( ! empty( $component['__release'] ) && ! nextpress_prepare_release_block( $component, $block_dir ) ) {
				continue;
			}
			register_block_type( $block_dir );
		}
	}
);

/**
 * Block aus dem Builder-Volume vorbereiten: Das Editor-Skript wird hier mit den Abhängigkeiten
 * aus registry.json registriert. register_block_type() findet den Handle dann schon vor und
 * bindet keine index.asset.php ein, aus dem beschreibbaren Volume wird also nie PHP ausgeführt.
 * Liegt trotzdem PHP im Block-Verzeichnis, wird der Block nicht registriert.
 */
function nextpress_prepare_release_block( array $component, string $block_dir ): bool {
	if ( glob( $block_dir . '/*.php' ) ) {
		error_log( 'NextPress: PHP-Datei im Release-Block ' . $component['blockName'] . ', Block nicht registriert' );
		return false;
	}
	$metadata = json_decode( (string) file_get_contents( $block_dir . '/block.json' ), true );
	if ( ! is_array( $metadata ) || ( $metadata['name'] ?? '' ) !== $component['blockName'] ) {
		error_log( 'NextPress: ungültiges block.json für ' . $component['blockName'] );
		return false;
	}
	$asset  = is_array( $component['assets']['editorScript'] ?? null ) ? $component['assets']['editorScript'] : array();
	$deps   = array_values( array_filter( (array) ( $asset['dependencies'] ?? array() ), static fn( $dep ) => is_string( $dep ) && preg_match( '/^[a-z0-9-]+$/', $dep ) ) );
	$handle = generate_block_asset_handle( $component['blockName'], 'editorScript' );
	if ( ! wp_script_is( $handle, 'registered' ) ) {
		wp_register_script(
			$handle,
			content_url( substr( $block_dir, strlen( WP_CONTENT_DIR ) ) . '/index.js' ),
			$deps,
			is_string( $asset['version'] ?? null ) ? $asset['version'] : ( $component['manifestHash'] ?? false ),
			false
		);
	}
	// Styles aus block.json (z. B. kompiliertes SCSS eigener Blöcke) ebenso vorab mit content_url()
	// registrieren: Core leitet die URL für Dateien außerhalb von Plugins/Themes mit plugins_url() falsch ab.
	foreach ( array( 'editorStyle', 'style' ) as $field ) {
		$entries = isset( $metadata[ $field ] ) ? (array) $metadata[ $field ] : array();
		foreach ( array_values( $entries ) as $index => $entry ) {
			if ( ! is_string( $entry ) || ! preg_match( '#^file:\./([A-Za-z0-9_-]+(?:/[A-Za-z0-9_-]+)*\.css)$#', $entry, $match ) ) {
				continue;
			}
			$style_file = $block_dir . '/' . $match[1];
			$style      = generate_block_asset_handle( $component['blockName'], $field, $index );
			if ( ! file_exists( $style_file ) || wp_style_is( $style, 'registered' ) ) {
				continue;
			}
			wp_register_style(
				$style,
				content_url( substr( $style_file, strlen( WP_CONTENT_DIR ) ) ),
				array(),
				is_string( $asset['version'] ?? null ) ? $asset['version'] : ( $component['manifestHash'] ?? false )
			);
		}
	}
	return true;
}

add_action(
	'graphql_register_types',
	function () {
		$registry = NextPress_Component_Registry::instance();
		foreach ( array_merge( $registry->all(), $registry->staged() ) as $component ) {
			graphql_register_types_function( $component['cpt']['graphqlTypeName'], $component['meta'] );
		}
	}
);
