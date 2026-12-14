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

// Beim Löschen des Plugins: Einstellungen und verschlüsselten Key entfernen.
// Rollen bleiben, solange ihnen User zugeordnet sind (sonst wären diese rollenlos).
if ( ! defined( 'WP_UNINSTALL_PLUGIN' ) ) {
	exit;
}

foreach ( array( 'npvc_settings', 'npvc_api_key', 'npvc_api_key_hint', 'npvc_roles_version' ) as $npvc_option ) {
	delete_option( $npvc_option );
}

// Unterhaltungen, Runs und Changesets (eigene Tabellen). Die Design-Tokens
// (nextpress_theme_settings) bleiben: sie gehören zum Erscheinungsbild der Website.
require_once __DIR__ . '/includes/class-npvc-db.php';
NPVC_Db::uninstall();
wp_clear_scheduled_hook( 'npvc_gc' );

foreach ( array( 'vibe_coder', 'vibe_coder_admin' ) as $npvc_role ) {
	if ( ! get_users( array( 'role' => $npvc_role, 'number' => 1, 'fields' => 'ID' ) ) ) {
		remove_role( $npvc_role );
	}
}
