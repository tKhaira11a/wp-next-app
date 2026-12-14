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
 * Rollen und Capabilities (ARCHITECTURE.md §4, E-2, E-5, E-7).
 *
 * Die Rollen werden bei Aktivierung und bei jeder Versionsänderung von ROLES_VERSION neu
 * geschrieben, damit Capability-Änderungen ohne Reaktivierung ankommen.
 */
final class NPVC_Roles {

	const ROLES_VERSION = 1;
	const OPTION        = 'npvc_roles_version';

	const CAP_CHAT       = 'nextpress_vibe_chat';
	const CAP_APPLY      = 'nextpress_vibe_apply';
	const CAP_COMPONENTS = 'nextpress_vibe_components';
	/** Markiert den technischen Next.js-User (E-7). */
	const CAP_FRONTEND = 'nextpress_frontend';

	const ROLE_CODER    = 'vibe_coder';
	const ROLE_ADMIN    = 'vibe_coder_admin';
	const ROLE_FRONTEND = 'nextpress_frontend';

	/** @return array<string,bool> */
	public static function coder_caps(): array {
		return array(
			'read'                 => true,
			'upload_files'         => true,
			self::CAP_CHAT         => true,
			self::CAP_APPLY        => true,
			// Inhalts-Rechte der Tools. Schreiben läuft trotzdem nur über bestätigte Changesets:
			// die Rolle erreicht weder den Editor noch wp/v2 (NPVC_Lockdown).
			'edit_pages'           => true,
			'publish_pages'        => true,
			'edit_published_pages' => true,
			'edit_others_pages'    => true,
			'edit_posts'           => true,
			'publish_posts'        => true,
			'edit_published_posts' => true,
			'edit_others_posts'    => true,
			'edit_theme_options'   => true,
			'manage_categories'    => true,
		);
	}

	/** @return array<string,bool> */
	public static function frontend_caps(): array {
		// Minimal für WPGraphQL-Vorschau (Entwürfe brauchen edit_posts/edit_pages des Post-Typs,
		// private Inhalte read_private_*) und Redirection-Lesezugriff (NPVC_Frontend_Role).
		return array(
			'read'               => true,
			'edit_posts'         => true,
			'edit_pages'         => true,
			'read_private_posts' => true,
			'read_private_pages' => true,
			self::CAP_FRONTEND   => true,
		);
	}

	public static function install(): void {
		remove_role( self::ROLE_CODER );
		remove_role( self::ROLE_ADMIN );
		remove_role( self::ROLE_FRONTEND );

		add_role( self::ROLE_CODER, 'Vibe-Coder', self::coder_caps() );
		add_role( self::ROLE_ADMIN, 'Vibe-Coder-Admin', self::coder_caps() + array( self::CAP_COMPONENTS => true ) );
		add_role( self::ROLE_FRONTEND, 'NextPress Frontend (technisch)', self::frontend_caps() );

		$admin = get_role( 'administrator' );
		if ( $admin ) {
			foreach ( array( self::CAP_CHAT, self::CAP_APPLY, self::CAP_COMPONENTS ) as $cap ) {
				$admin->add_cap( $cap );
			}
		}
		update_option( self::OPTION, self::ROLES_VERSION, false );
	}

	public static function maybe_upgrade(): void {
		if ( (int) get_option( self::OPTION, 0 ) !== self::ROLES_VERSION ) {
			self::install();
		}
	}

	/**
	 * Rollen bleiben bei Deaktivierung bestehen (sonst verlieren zugeordnete User ihre Rolle).
	 * Ohne aktives Plugin gibt es aber keinen Lockdown: deshalb die Chat-Capability entziehen,
	 * damit Vibe-Coder nicht plötzlich den normalen Admin-Bereich mit Inhaltsrechten sehen.
	 */
	public static function deactivate(): void {
		foreach ( array( self::ROLE_CODER, self::ROLE_ADMIN ) as $role_name ) {
			$role = get_role( $role_name );
			if ( ! $role ) {
				continue;
			}
			foreach ( array_keys( $role->capabilities ) as $cap ) {
				if ( 'read' !== $cap ) {
					$role->remove_cap( $cap );
				}
			}
		}
		delete_option( self::OPTION );
	}
}
