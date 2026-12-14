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
		foreach ( $registry->all() as $component ) {
			$cpt = $component['cpt'];
			nextpress_register_block_cpt(
				$cpt['slug'],
				$cpt['label'],
				$cpt['graphqlSingleName'],
				$cpt['graphqlPluralName'],
				$component['meta']
			);
			$block_dir = $registry->block_dir( $component );
			if ( file_exists( $block_dir . '/block.json' ) ) {
				register_block_type( $block_dir );
			} else {
				error_log( 'NextPress: Block-Build fehlt für ' . $component['blockName'] . ' (' . $block_dir . ')' );
			}
		}
	}
);

add_action(
	'graphql_register_types',
	function () {
		foreach ( NextPress_Component_Registry::instance()->all() as $component ) {
			graphql_register_types_function( $component['cpt']['graphqlTypeName'], $component['meta'] );
		}
	}
);
