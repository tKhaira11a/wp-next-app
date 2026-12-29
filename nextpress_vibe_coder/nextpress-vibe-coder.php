<?php
/**
 * Plugin Name:       NextPress Vibe-Coder
 * Description:       AI-Chat-Admin für NextPress: Rolle „Vibe-Coder“, abgeschotteter Admin-Bereich, Provider-Einstellungen.
 * Version:           0.2.0
 * Requires at least: 7.1
 * Requires PHP:      8.1
 * Author:            Tarik Khairalla - www.khairalla-code.com
 * License:           GPL-3.0-or-later
 * License URI:       https://www.gnu.org/licenses/gpl-3.0.html
 * Text Domain:       nextpress-vibe-coder
 * Domain Path:       /languages
 *
 * @package nextpress-vibe-coder
 */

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

define( 'NPVC_VERSION', '0.3.0' );
define( 'NPVC_FILE', __FILE__ );
define( 'NPVC_DIR', __DIR__ );
define( 'NPVC_TEXTDOMAIN', 'nextpress-vibe-coder' );
/** Slug der Chat-Seite im Admin (admin.php?page=…). */
define( 'NPVC_CHAT_PAGE', 'nextpress-vibe-coder' );
define( 'NPVC_SETTINGS_PAGE', 'nextpress-vibe-coder-settings' );

require_once __DIR__ . '/includes/class-npvc-config.php';
require_once __DIR__ . '/includes/class-npvc-roles.php';
require_once __DIR__ . '/includes/class-npvc-crypto.php';
require_once __DIR__ . '/includes/class-npvc-settings.php';
require_once __DIR__ . '/includes/class-npvc-agent-client.php';
require_once __DIR__ . '/includes/class-npvc-builder-client.php';
require_once __DIR__ . '/includes/class-npvc-lockdown.php';
require_once __DIR__ . '/includes/class-npvc-frontend-role.php';
require_once __DIR__ . '/includes/class-npvc-admin.php';
require_once __DIR__ . '/includes/class-npvc-rest.php';
require_once __DIR__ . '/includes/class-npvc-db.php';
require_once __DIR__ . '/includes/class-npvc-runs.php';
require_once __DIR__ . '/includes/class-npvc-run-token.php';
require_once __DIR__ . '/includes/class-npvc-revalidate.php';
require_once __DIR__ . '/includes/class-npvc-theme-settings.php';
require_once __DIR__ . '/includes/class-npvc-page-editor.php';
require_once __DIR__ . '/includes/class-npvc-changesets.php';
require_once __DIR__ . '/includes/class-npvc-abilities.php';
require_once __DIR__ . '/includes/class-npvc-chat-rest.php';
require_once __DIR__ . '/includes/class-npvc-source-revisions.php';
require_once __DIR__ . '/includes/class-npvc-components.php';
require_once __DIR__ . '/includes/class-npvc-builder-rest.php';
require_once __DIR__ . '/includes/class-npvc-history-admin.php';
require_once __DIR__ . '/includes/class-npvc-component-admin.php';

register_activation_hook(
	__FILE__,
	static function () {
		NPVC_Roles::install();
		NPVC_Db::install();
	}
);
register_deactivation_hook(
	__FILE__,
	static function () {
		NPVC_Roles::deactivate();
		wp_clear_scheduled_hook( 'npvc_gc' );
	}
);

add_action(
	'plugins_loaded',
	static function () {
		load_plugin_textdomain( NPVC_TEXTDOMAIN, false, dirname( plugin_basename( NPVC_FILE ) ) . '/languages' );
		NPVC_Roles::maybe_upgrade();
		NPVC_Lockdown::init();
		NPVC_Frontend_Role::init();
		NPVC_Settings::init();
		NPVC_Admin::init();
		NPVC_Rest::init();
		NPVC_Db::maybe_upgrade();
		NPVC_Run_Token::init();
		NPVC_Theme_Settings::init();
		NPVC_Changesets::init();
		NPVC_Abilities::init();
		NPVC_Chat_Rest::init();
		NPVC_Components::init();
		NPVC_Builder_Rest::init();
		NPVC_History_Admin::init();
		NPVC_Component_Admin::init();
	}
);
