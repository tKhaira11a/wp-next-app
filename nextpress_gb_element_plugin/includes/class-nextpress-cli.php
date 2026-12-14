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
 * WP-CLI: Werkzeuge rund um Manifest-Komponenten und den Block-Composer.
 * Wird u. a. vom Roundtrip-Test (scripts/test-roundtrip.sh) verwendet.
 */
final class NextPress_CLI {

	/**
	 * Listet die registrierten Manifest-Komponenten.
	 *
	 * ## OPTIONS
	 *
	 * [--format=<format>]
	 * : table, json
	 * ---
	 * default: table
	 * ---
	 *
	 * @param array $args
	 * @param array $assoc
	 */
	public function components( $args, $assoc ) {
		$rows = array_map(
			static function ( $c ) {
				return array(
					'slug'  => $c['slug'],
					'block' => $c['blockName'],
					'cpt'   => $c['cpt']['slug'],
					'token' => $c['token']['name'],
				);
			},
			NextPress_Component_Registry::instance()->all()
		);
		WP_CLI\Utils\format_items( $assoc['format'] ?? 'table', $rows, array( 'slug', 'block', 'cpt', 'token' ) );
	}

	/**
	 * Erzeugt eine Seite aus einer Block-Beschreibung (JSON).
	 *
	 * ## OPTIONS
	 *
	 * <file>
	 * : JSON-Datei mit einer Liste von Block-Knoten (siehe NextPress_Block_Composer).
	 *
	 * --title=<title>
	 * : Seitentitel.
	 *
	 * [--status=<status>]
	 * : Status der Seite und der Block-CPTs.
	 * ---
	 * default: publish
	 * options:
	 *   - publish
	 *   - draft
	 * ---
	 *
	 * [--porcelain]
	 * : Nur die Seiten-ID ausgeben.
	 *
	 * @param array $args
	 * @param array $assoc
	 */
	public function compose( $args, $assoc ) {
		$nodes = json_decode( (string) file_get_contents( $args[0] ), true );
		if ( ! is_array( $nodes ) ) {
			WP_CLI::error( 'Datei enthält kein gültiges JSON-Array.' );
		}
		$status   = $assoc['status'] ?? 'publish';
		$composer = new NextPress_Block_Composer( NextPress_Component_Registry::instance(), new NextPress_WP_Cpt_Writer( $status ) );
		try {
			$content = $composer->compose( $nodes );
		} catch ( NextPress_Composer_Exception $e ) {
			WP_CLI::error( $e->getMessage() );
		}
		$page_id = wp_insert_post(
			array(
				'post_type'     => 'page',
				'post_title'    => $assoc['title'],
				'post_status'   => $status,
				'post_content'  => $content,
				'page_template' => 'templates/nextpress.php',
			),
			true
		);
		if ( is_wp_error( $page_id ) ) {
			WP_CLI::error( $page_id->get_error_message() );
		}
		if ( isset( $assoc['porcelain'] ) ) {
			WP_CLI::line( (string) $page_id );
			return;
		}
		WP_CLI::success( sprintf( 'Seite %d angelegt, %d Block-CPTs.', $page_id, count( $composer->created() ) ) );
	}

	/**
	 * Zählt alle Posts der Block-CPTs (Manifest-Komponenten), z. B. um Duplikate zu erkennen.
	 *
	 * @subcommand count-cpts
	 *
	 * @param array $args
	 * @param array $assoc
	 */
	public function count_cpts( $args, $assoc ) {
		$total = 0;
		foreach ( NextPress_Component_Registry::instance()->all() as $component ) {
			$counts = (array) wp_count_posts( $component['cpt']['slug'] );
			$total += array_sum( array_map( 'intval', $counts ) );
		}
		WP_CLI::line( (string) $total );
	}
}

WP_CLI::add_command( 'nextpress', 'NextPress_CLI' );
