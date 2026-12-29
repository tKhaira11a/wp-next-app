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
 * @wordpress/scripts-Standardkonfiguration plus Alias für die gemeinsamen Editor-Helfer
 * (@nextpress/editor), die eigener Block-Code aus Komponenten-Paketen importiert.
 */
const path = require( 'path' );
const defaults = require( '@wordpress/scripts/config/webpack.config' );

const withAlias = ( config ) => ( {
	...config,
	resolve: {
		...( config.resolve || {} ),
		alias: {
			...( config.resolve?.alias || {} ),
			'@nextpress/editor': path.resolve( __dirname, 'src/editor-runtime' ),
		},
	},
} );

module.exports = Array.isArray( defaults ) ? defaults.map( withAlias ) : withAlias( defaults );
