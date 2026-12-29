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
 * Changesets (ARCHITECTURE §5): Entwurf → Übernehmen → Rückgängig.
 *
 * Operationen (op):
 *  post.create  neuer Post/Seite, als draft angelegt; Inhalt wird direkt im Entwurf bearbeitet
 *  post.update  bestehender Post: Live-Post bleibt unverändert, Soll-Felder liegen in after_state
 *  seo.set      Yoast-Titel/Beschreibung eines Posts
 *  media.alt    Alt-Text eines Bildes
 *  css.set      Zusätzliches CSS (Customizer)
 *  menu.set     Hauptmenü (Location primary-menu)
 *  theme.set    Design-Tokens (Option nextpress_theme_settings, E-4)
 *
 * Block-CPTs entstehen immer neu als draft (copy-on-write) mit Meta _nextpress_vibe_changeset.
 */
final class NPVC_Changesets {

	const META_CHANGESET = '_nextpress_vibe_changeset';
	const MENU_LOCATION  = 'primary-menu';
	const TEMPLATE_NEXT  = 'templates/nextpress.php';
	const POST_FIELDS    = array( 'post_title', 'post_name', 'post_excerpt', 'post_content', 'page_template' );

	public static function init(): void {
		add_action( 'npvc_gc', array( __CLASS__, 'gc' ) );
		if ( ! wp_next_scheduled( 'npvc_gc' ) ) {
			wp_schedule_event( time() + HOUR_IN_SECONDS, 'daily', 'npvc_gc' );
		}
	}

	/* ------------------------------------------------------------------ */
	/* Datenzugriff                                                        */
	/* ------------------------------------------------------------------ */

	public static function get( int $id ): ?array {
		global $wpdb;
		$row = $wpdb->get_row( $wpdb->prepare( 'SELECT * FROM ' . NPVC_Db::table( 'changesets' ) . ' WHERE id = %d', $id ), ARRAY_A ); // phpcs:ignore
		return $row ? $row : null;
	}

	/** Offenes Changeset einer Art: content (Inhalte, sofort) oder code (Komponenten, per Build). */
	public static function open_for( int $conversation_id, string $kind = 'content' ): ?array {
		global $wpdb;
		$row = $wpdb->get_row( // phpcs:ignore
			$wpdb->prepare( 'SELECT * FROM ' . NPVC_Db::table( 'changesets' ) . " WHERE conversation_id = %d AND kind = %s AND status = 'draft' ORDER BY id DESC LIMIT 1", $conversation_id, $kind ), // phpcs:ignore
			ARRAY_A
		);
		return $row ? $row : null;
	}

	public static function open_or_create( int $conversation_id, int $user_id, string $kind = 'content' ): array {
		$open = self::open_for( $conversation_id, $kind );
		if ( $open ) {
			return $open;
		}
		global $wpdb;
		$wpdb->insert(
			NPVC_Db::table( 'changesets' ),
			array(
				'conversation_id' => $conversation_id,
				'user_id'         => $user_id,
				'kind'            => $kind,
				'status'          => 'draft',
				'created_at'      => NPVC_Db::now(),
			)
		);
		return self::get( (int) $wpdb->insert_id );
	}

	/** @return array<int, array> */
	public static function for_conversation( int $conversation_id ): array {
		global $wpdb;
		return (array) $wpdb->get_results( // phpcs:ignore
			$wpdb->prepare( 'SELECT * FROM ' . NPVC_Db::table( 'changesets' ) . ' WHERE conversation_id = %d ORDER BY id ASC', $conversation_id ), // phpcs:ignore
			ARRAY_A
		);
	}

	/** @return array<int, array> */
	public static function ops( int $changeset_id ): array {
		global $wpdb;
		$rows = (array) $wpdb->get_results( // phpcs:ignore
			$wpdb->prepare( 'SELECT * FROM ' . NPVC_Db::table( 'changeset_ops' ) . ' WHERE changeset_id = %d ORDER BY seq ASC, id ASC', $changeset_id ), // phpcs:ignore
			ARRAY_A
		);
		foreach ( $rows as &$row ) {
			$row['before_state'] = (array) NPVC_Db::decode( $row['before_state'] );
			$row['after_state']  = (array) NPVC_Db::decode( $row['after_state'] );
			$row['draft_refs']   = (array) NPVC_Db::decode( $row['draft_refs'] );
		}
		return $rows;
	}

	private static function find_op( int $changeset_id, string $op, string $target_type, ?int $target_id ): ?array {
		foreach ( self::ops( $changeset_id ) as $row ) {
			if ( $row['op'] === $op && $row['target_type'] === $target_type && (int) $row['target_id'] === (int) $target_id ) {
				return $row;
			}
		}
		return null;
	}

	public static function save_op( int $changeset_id, string $op, string $target_type, ?int $target_id, array $before, array $after, array $refs = array() ): int {
		global $wpdb;
		$table    = NPVC_Db::table( 'changeset_ops' );
		$existing = self::find_op( $changeset_id, $op, $target_type, $target_id );
		if ( $existing ) {
			$wpdb->update(
				$table,
				array(
					'after_state' => NPVC_Db::encode( $after ),
					'draft_refs'  => NPVC_Db::encode( $refs ),
				),
				array( 'id' => $existing['id'] )
			);
			return (int) $existing['id'];
		}
		return self::insert_op( $changeset_id, $op, $target_type, $target_id, $before, $after, $refs );
	}

	/** Neue Operation ohne Abgleich mit vorhandenen (z. B. mehrere Komponenten aus derselben Quelle). */
	public static function insert_op( int $changeset_id, string $op, string $target_type, ?int $target_id, array $before, array $after, array $refs = array() ): int {
		global $wpdb;
		$table = NPVC_Db::table( 'changeset_ops' );
		$seq   = (int) $wpdb->get_var( $wpdb->prepare( "SELECT COALESCE(MAX(seq), 0) + 1 FROM $table WHERE changeset_id = %d", $changeset_id ) ); // phpcs:ignore
		$wpdb->insert(
			$table,
			array(
				'changeset_id' => $changeset_id,
				'seq'          => $seq,
				'op'           => $op,
				'target_type'  => $target_type,
				'target_id'    => $target_id,
				'before_state' => NPVC_Db::encode( $before ),
				'after_state'  => NPVC_Db::encode( $after ),
				'draft_refs'   => NPVC_Db::encode( $refs ),
				'status'       => 'pending',
			)
		);
		return (int) $wpdb->insert_id;
	}

	public static function set_status( int $id, string $status, array $fields = array() ): void {
		global $wpdb;
		$wpdb->update( NPVC_Db::table( 'changesets' ), array( 'status' => $status ) + $fields, array( 'id' => $id ) );
	}

	private static function set_op( int $op_id, array $fields ): void {
		global $wpdb;
		foreach ( array( 'before_state', 'after_state', 'draft_refs' ) as $json ) {
			if ( isset( $fields[ $json ] ) && is_array( $fields[ $json ] ) ) {
				$fields[ $json ] = NPVC_Db::encode( $fields[ $json ] );
			}
		}
		$wpdb->update( NPVC_Db::table( 'changeset_ops' ), $fields, array( 'id' => $op_id ) );
	}

	/* ------------------------------------------------------------------ */
	/* Posts: Entwurfszustand                                              */
	/* ------------------------------------------------------------------ */

	/** Live-Felder eines Posts. */
	public static function live_fields( WP_Post $post ): array {
		return array(
			'post_title'    => $post->post_title,
			'post_name'     => $post->post_name,
			'post_excerpt'  => $post->post_excerpt,
			'post_content'  => $post->post_content,
			// "default" statt "": nur so setzt wp_update_post das Standard-Template wieder.
			'page_template' => (string) ( get_page_template_slug( $post ) ?: 'default' ),
			'post_status'   => $post->post_status,
		);
	}

	/**
	 * Felder eines Posts aus Sicht des offenen Changesets (Entwurf vor Live).
	 *
	 * @return array|null null, wenn der Post nicht existiert.
	 */
	public static function effective_fields( ?array $changeset, int $post_id ): ?array {
		$post = get_post( $post_id );
		if ( ! $post instanceof WP_Post ) {
			return null;
		}
		$fields = self::live_fields( $post );
		if ( $changeset ) {
			$op = self::find_op( (int) $changeset['id'], 'post.update', 'post', $post_id );
			if ( $op ) {
				$fields = array_merge( $fields, (array) ( $op['after_state']['fields'] ?? array() ) );
				if ( isset( $op['after_state']['status'] ) ) {
					$fields['post_status'] = $op['after_state']['status'];
				}
			}
			$created = self::find_op( (int) $changeset['id'], 'post.create', 'post', $post_id );
			if ( $created && isset( $created['after_state']['status'] ) ) {
				$fields['post_status'] = $created['after_state']['status'];
			}
		}
		return $fields;
	}

	public static function is_created_in( array $changeset, int $post_id ): bool {
		return null !== self::find_op( (int) $changeset['id'], 'post.create', 'post', $post_id );
	}

	/**
	 * Legt einen neuen Post als Entwurf an.
	 *
	 * @return int|WP_Error
	 */
	public static function create_post( array $changeset, string $type, array $fields, string $desired_status ) {
		$args = array(
			'post_type'    => $type,
			'post_status'  => 'draft',
			'post_title'   => $fields['post_title'] ?? '',
			'post_name'    => $fields['post_name'] ?? '',
			'post_excerpt' => $fields['post_excerpt'] ?? '',
			'post_content' => $fields['post_content'] ?? '',
			'post_author'  => (int) $changeset['user_id'],
			'meta_input'   => array( self::META_CHANGESET => (int) $changeset['id'] ),
		);
		if ( 'page' === $type ) {
			$args['page_template'] = $fields['page_template'] ?? self::TEMPLATE_NEXT;
		}
		$id = wp_insert_post( wp_slash( $args ), true );
		if ( is_wp_error( $id ) ) {
			return $id;
		}
		self::save_op( (int) $changeset['id'], 'post.create', 'post', (int) $id, array(), array( 'status' => $desired_status, 'type' => $type ) );
		return (int) $id;
	}

	/**
	 * Schreibt geänderte Felder: bei im Changeset angelegten Posts direkt in den Entwurf,
	 * bei bestehenden Posts nur in die Operation (Live bleibt unverändert).
	 *
	 * @param array       $fields  Teilmenge von POST_FIELDS.
	 * @param string|null $status  Status-Wunsch nach dem Übernehmen (publish|draft|private|trash).
	 * @return true|WP_Error
	 */
	public static function update_post( array $changeset, int $post_id, array $fields, ?string $status = null ) {
		$post = get_post( $post_id );
		if ( ! $post instanceof WP_Post ) {
			return new WP_Error( 'npvc_not_found', 'Beitrag nicht gefunden.' );
		}
		$fields = array_intersect_key( $fields, array_flip( self::POST_FIELDS ) );

		$created = self::find_op( (int) $changeset['id'], 'post.create', 'post', $post_id );
		if ( $created ) {
			if ( $fields ) {
				$args = array( 'ID' => $post_id ) + $fields;
				if ( 'page' !== $post->post_type ) {
					unset( $args['page_template'] );
				}
				$result = wp_update_post( wp_slash( $args ), true );
				if ( is_wp_error( $result ) ) {
					return $result;
				}
			}
			if ( null !== $status ) {
				$after           = $created['after_state'];
				$after['status'] = 'trash' === $status ? 'discard' : $status;
				self::save_op( (int) $changeset['id'], 'post.create', 'post', $post_id, array(), $after );
			}
			return true;
		}

		$existing = self::find_op( (int) $changeset['id'], 'post.update', 'post', $post_id );
		$before   = $existing ? $existing['before_state'] : self::live_fields( $post );
		$after    = $existing ? $existing['after_state'] : array( 'fields' => array() );
		if ( 'page' !== $post->post_type ) {
			unset( $fields['page_template'] );
		}
		$after['fields'] = array_merge( (array) $after['fields'], $fields );
		if ( null !== $status ) {
			$after['status'] = $status;
		}
		self::save_op( (int) $changeset['id'], 'post.update', 'post', $post_id, $before, $after );
		return true;
	}

	/* ------------------------------------------------------------------ */
	/* Einfache Operationen                                                */
	/* ------------------------------------------------------------------ */

	public static function set_seo( array $changeset, int $post_id, array $values ): void {
		$existing = self::find_op( (int) $changeset['id'], 'seo.set', 'post', $post_id );
		$before   = $existing ? $existing['before_state'] : self::seo_values( $post_id );
		$after    = array_merge( $existing ? $existing['after_state'] : $before, $values );
		self::save_op( (int) $changeset['id'], 'seo.set', 'post', $post_id, $before, $after );
	}

	public static function seo_values( int $post_id ): array {
		return array(
			'title'       => (string) get_post_meta( $post_id, '_yoast_wpseo_title', true ),
			'description' => (string) get_post_meta( $post_id, '_yoast_wpseo_metadesc', true ),
		);
	}

	public static function set_alt( array $changeset, int $attachment_id, string $alt ): void {
		$existing = self::find_op( (int) $changeset['id'], 'media.alt', 'attachment', $attachment_id );
		$before   = $existing ? $existing['before_state'] : array( 'alt' => (string) get_post_meta( $attachment_id, '_wp_attachment_image_alt', true ) );
		self::save_op( (int) $changeset['id'], 'media.alt', 'attachment', $attachment_id, $before, array( 'alt' => $alt ) );
	}

	public static function set_css( array $changeset, string $css ): void {
		$existing = self::find_op( (int) $changeset['id'], 'css.set', 'custom_css', null );
		$before   = $existing ? $existing['before_state'] : array( 'css' => (string) wp_get_custom_css() );
		self::save_op( (int) $changeset['id'], 'css.set', 'custom_css', null, $before, array( 'css' => $css ) );
	}

	public static function set_menu( array $changeset, array $items ): void {
		$existing = self::find_op( (int) $changeset['id'], 'menu.set', 'menu', null );
		$before   = $existing ? $existing['before_state'] : array( 'items' => self::menu_items() );
		self::save_op( (int) $changeset['id'], 'menu.set', 'menu', null, $before, array( 'items' => $items ) );
	}

	public static function set_theme( array $changeset, array $settings ): void {
		$existing = self::find_op( (int) $changeset['id'], 'theme.set', 'theme', null );
		$before   = $existing ? $existing['before_state'] : array( 'settings' => NPVC_Theme_Settings::get() );
		self::save_op( (int) $changeset['id'], 'theme.set', 'theme', null, $before, array( 'settings' => $settings ) );
	}

	/** Entwurfswert einer einfachen Operation (oder null). */
	public static function pending_value( ?array $changeset, string $op, string $target_type, ?int $target_id = null ): ?array {
		if ( ! $changeset ) {
			return null;
		}
		$row = self::find_op( (int) $changeset['id'], $op, $target_type, $target_id );
		return $row ? $row['after_state'] : null;
	}

	/* ------------------------------------------------------------------ */
	/* Menü                                                                */
	/* ------------------------------------------------------------------ */

	/** Hauptmenü als Liste {title,url|postId,children[]}. */
	public static function menu_items(): array {
		$locations = get_nav_menu_locations();
		$menu_id   = (int) ( $locations[ self::MENU_LOCATION ] ?? 0 );
		if ( ! $menu_id ) {
			return array();
		}
		$items = (array) wp_get_nav_menu_items( $menu_id );
		$tree  = array();
		$byid  = array();
		foreach ( $items as $item ) {
			$entry = array( 'title' => (string) $item->title );
			if ( 'post_type' === $item->type ) {
				$entry['postId'] = (int) $item->object_id;
			} else {
				$entry['url'] = (string) $item->url;
			}
			$entry['children']          = array();
			$byid[ (int) $item->ID ] = $entry;
		}
		foreach ( $items as $item ) {
			$parent = (int) $item->menu_item_parent;
			if ( $parent && isset( $byid[ $parent ] ) ) {
				$byid[ $parent ]['children'][] = &$byid[ (int) $item->ID ];
			}
		}
		foreach ( $items as $item ) {
			if ( ! (int) $item->menu_item_parent || ! isset( $byid[ (int) $item->menu_item_parent ] ) ) {
				$tree[] = $byid[ (int) $item->ID ];
			}
		}
		return json_decode( (string) wp_json_encode( $tree ), true );
	}

	/** @return true|WP_Error */
	private static function write_menu( array $items ) {
		$locations = get_nav_menu_locations();
		$menu_id   = (int) ( $locations[ self::MENU_LOCATION ] ?? 0 );
		if ( ! $menu_id ) {
			$menu_id = wp_create_nav_menu( __( 'Hauptmenü', 'nextpress-vibe-coder' ) );
			if ( is_wp_error( $menu_id ) ) {
				$existing = wp_get_nav_menu_object( __( 'Hauptmenü', 'nextpress-vibe-coder' ) );
				if ( ! $existing ) {
					return $menu_id;
				}
				$menu_id = (int) $existing->term_id;
			}
			$locations[ self::MENU_LOCATION ] = (int) $menu_id;
			set_theme_mod( 'nav_menu_locations', $locations );
		}
		foreach ( (array) wp_get_nav_menu_items( $menu_id, array( 'post_status' => 'any' ) ) as $old ) {
			wp_delete_post( (int) $old->ID, true );
		}
		$add = static function ( array $list, int $parent ) use ( &$add, $menu_id ) {
			foreach ( $list as $item ) {
				$args = array(
					'menu-item-title'     => (string) ( $item['title'] ?? '' ),
					'menu-item-status'    => 'publish',
					'menu-item-parent-id' => $parent,
				);
				if ( ! empty( $item['postId'] ) && get_post( (int) $item['postId'] ) ) {
					$args['menu-item-type']      = 'post_type';
					$args['menu-item-object']    = get_post_type( (int) $item['postId'] );
					$args['menu-item-object-id'] = (int) $item['postId'];
				} else {
					$args['menu-item-type'] = 'custom';
					$args['menu-item-url']  = esc_url_raw( (string) ( $item['url'] ?? '' ) );
				}
				$id = wp_update_nav_menu_item( $menu_id, 0, $args );
				if ( ! is_wp_error( $id ) && ! empty( $item['children'] ) ) {
					$add( (array) $item['children'], (int) $id );
				}
			}
		};
		$add( $items, 0 );
		return true;
	}

	/* ------------------------------------------------------------------ */
	/* Block-CPTs                                                          */
	/* ------------------------------------------------------------------ */

	/** Alle cptId-Attribute im Inhalt (rekursiv). @return array<int,int> */
	public static function referenced_cpt_ids( string $content ): array {
		$ids  = array();
		$walk = static function ( array $blocks ) use ( &$walk, &$ids ) {
			foreach ( $blocks as $block ) {
				if ( isset( $block['attrs']['cptId'] ) && is_numeric( $block['attrs']['cptId'] ) ) {
					$ids[] = (int) $block['attrs']['cptId'];
				}
				$walk( $block['innerBlocks'] ?? array() );
			}
		};
		$walk( parse_blocks( $content ) );
		return array_values( array_unique( $ids ) );
	}

	/** Draft-CPTs dieses Changesets. @return array<int,int> */
	private static function draft_cpts( int $changeset_id ): array {
		global $wpdb;
		return array_map(
			'intval',
			(array) $wpdb->get_col( // phpcs:ignore
				$wpdb->prepare(
					"SELECT p.ID FROM {$wpdb->posts} p INNER JOIN {$wpdb->postmeta} m ON m.post_id = p.ID AND m.meta_key = %s WHERE m.meta_value = %s AND p.post_status = 'draft' AND p.post_type NOT IN ('page','post','attachment')",
					self::META_CHANGESET,
					(string) $changeset_id
				)
			)
		);
	}

	/** Veröffentlicht die vom Inhalt referenzierten Draft-CPTs des Changesets. @return array<int,int> */
	private static function publish_cpts( int $changeset_id, string $content ): array {
		$drafts    = self::draft_cpts( $changeset_id );
		$published = array();
		foreach ( array_intersect( self::referenced_cpt_ids( $content ), $drafts ) as $id ) {
			wp_update_post( array( 'ID' => $id, 'post_status' => 'publish' ) );
			$published[] = (int) $id;
		}
		return $published;
	}

	private static function unpublish_cpts( array $ids ): void {
		foreach ( $ids as $id ) {
			if ( 'publish' === get_post_status( (int) $id ) ) {
				wp_update_post( array( 'ID' => (int) $id, 'post_status' => 'draft' ) );
			}
		}
	}

	/* ------------------------------------------------------------------ */
	/* Übernehmen / Verwerfen / Rückgängig                                 */
	/* ------------------------------------------------------------------ */

	/** @return array|WP_Error Zusammenfassung nach dem Übernehmen. */
	public static function apply( int $id, int $user_id ) {
		$changeset = self::get( $id );
		if ( $changeset && 'code' === $changeset['kind'] ) {
			return NPVC_Components::apply( $changeset, $user_id );
		}
		if ( ! $changeset || 'draft' !== $changeset['status'] ) {
			return new WP_Error( 'npvc_changeset_state', __( 'Diese Änderung kann nicht (mehr) übernommen werden.', 'nextpress-vibe-coder' ), array( 'status' => 409 ) );
		}
		$ops = self::ops( $id );
		if ( ! $ops ) {
			return new WP_Error( 'npvc_changeset_empty', __( 'Die Änderung enthält keine Operationen.', 'nextpress-vibe-coder' ), array( 'status' => 409 ) );
		}
		foreach ( $ops as $op ) {
			$allowed = self::can_apply_op( $op );
			if ( is_wp_error( $allowed ) ) {
				return $allowed;
			}
		}
		self::set_status( $id, 'applying' );
		$done = array();
		self::suspend_revalidate();
		foreach ( $ops as $op ) {
			$result = self::apply_op( $changeset, $op );
			if ( is_wp_error( $result ) ) {
				foreach ( array_reverse( $done ) as $applied ) {
					self::revert_op( $applied );
				}
				self::resume_revalidate();
				self::set_status( $id, 'draft', array( 'error_message' => $result->get_error_message() ) );
				$result->add_data( array( 'status' => 409 ) );
				return $result;
			}
			$done[] = $result;
		}
		// Nicht referenzierte Zwischenstände (mehrfach bearbeitete Blöcke) gleich entfernen.
		foreach ( self::draft_cpts( $id ) as $orphan ) {
			wp_delete_post( $orphan, true );
		}
		self::resume_revalidate();
		self::set_status(
			$id,
			'applied',
			array(
				'applied_at'    => NPVC_Db::now(),
				'applied_by'    => $user_id,
				'error_message' => null,
			)
		);
		NPVC_Revalidate::now();
		return self::summary( $id );
	}

	/** Rechteprüfung beim Übernehmen (im Kontext des klickenden Users). @return true|WP_Error */
	private static function can_apply_op( array $op ) {
		$ok = true;
		switch ( $op['op'] ) {
			case 'post.create':
			case 'post.update':
				$post = get_post( (int) $op['target_id'] );
				if ( ! $post ) {
					return new WP_Error( 'npvc_not_found', __( 'Ein betroffener Beitrag existiert nicht mehr.', 'nextpress-vibe-coder' ), array( 'status' => 409 ) );
				}
				$status = 'post.create' === $op['op'] ? ( $op['after_state']['status'] ?? 'publish' ) : ( $op['after_state']['status'] ?? null );
				$ok     = current_user_can( 'edit_post', $post->ID );
				if ( $ok && 'publish' === $status ) {
					$ok = current_user_can( get_post_type_object( $post->post_type )->cap->publish_posts );
				}
				if ( $ok && 'trash' === $status ) {
					$ok = current_user_can( 'delete_post', $post->ID );
				}
				break;
			case 'seo.set':
				$ok = current_user_can( 'edit_post', (int) $op['target_id'] );
				break;
			case 'media.alt':
				$ok = current_user_can( 'edit_post', (int) $op['target_id'] );
				break;
			case 'css.set':
			case 'menu.set':
			case 'theme.set':
				$ok = current_user_can( 'edit_theme_options' );
				break;
		}
		return $ok ? true : new WP_Error( 'npvc_forbidden', __( 'Dir fehlen Rechte für einen Teil dieser Änderung.', 'nextpress-vibe-coder' ), array( 'status' => 403 ) );
	}

	/** @return array|WP_Error Die angewendete Operation (mit Zusatzdaten für revert_op). */
	private static function apply_op( array $changeset, array $op ) {
		$cs_id = (int) $changeset['id'];
		switch ( $op['op'] ) {
			case 'post.create':
				$post   = get_post( (int) $op['target_id'] );
				$status = $op['after_state']['status'] ?? 'publish';
				if ( 'discard' === $status ) {
					wp_delete_post( $post->ID, true );
					break;
				}
				$published = self::publish_cpts( $cs_id, $post->post_content );
				if ( $status !== $post->post_status ) {
					$result = wp_update_post( array( 'ID' => $post->ID, 'post_status' => $status ), true );
					if ( is_wp_error( $result ) ) {
						return $result;
					}
				}
				$op['draft_refs']  = array( 'published' => $published );
				$op['after_state'] = $op['after_state'] + array( 'content_hash' => md5( (string) get_post_field( 'post_content', $post->ID ) ) );
				break;

			case 'post.update':
				$post = get_post( (int) $op['target_id'] );
				if ( $post->post_content !== $op['before_state']['post_content'] || $post->post_title !== $op['before_state']['post_title'] ) {
					return new WP_Error( 'npvc_conflict', sprintf( __( '„%s“ wurde inzwischen von jemand anderem geändert. Bitte die Änderung neu anfordern.', 'nextpress-vibe-coder' ), $post->post_title ) );
				}
				$fields    = (array) ( $op['after_state']['fields'] ?? array() );
				$content   = $fields['post_content'] ?? $post->post_content;
				$published = self::publish_cpts( $cs_id, $content );
				$args      = array( 'ID' => $post->ID ) + $fields;
				$status    = $op['after_state']['status'] ?? null;
				if ( 'trash' === $status ) {
					$result = wp_trash_post( $post->ID ) ? $post->ID : new WP_Error( 'npvc_trash', 'Papierkorb fehlgeschlagen.' );
				} else {
					if ( $status ) {
						$args['post_status'] = $status;
					}
					$op['before_revision_id'] = self::latest_revision( $post->ID );
					$result                   = wp_update_post( wp_slash( $args ), true );
				}
				if ( is_wp_error( $result ) ) {
					self::unpublish_cpts( $published );
					return $result;
				}
				$op['after_revision_id'] = self::latest_revision( $post->ID );
				$op['draft_refs']        = array( 'published' => $published );
				$op['after_state']       = $op['after_state'] + array( 'content_hash' => md5( (string) get_post_field( 'post_content', $post->ID ) ) );
				break;

			case 'seo.set':
				update_post_meta( (int) $op['target_id'], '_yoast_wpseo_title', wp_slash( (string) ( $op['after_state']['title'] ?? '' ) ) );
				update_post_meta( (int) $op['target_id'], '_yoast_wpseo_metadesc', wp_slash( (string) ( $op['after_state']['description'] ?? '' ) ) );
				break;

			case 'media.alt':
				update_post_meta( (int) $op['target_id'], '_wp_attachment_image_alt', wp_slash( (string) $op['after_state']['alt'] ) );
				break;

			case 'css.set':
				if ( (string) wp_get_custom_css() !== (string) $op['before_state']['css'] ) {
					return new WP_Error( 'npvc_conflict', __( 'Das zusätzliche CSS wurde inzwischen geändert. Bitte die Änderung neu anfordern.', 'nextpress-vibe-coder' ) );
				}
				$result = wp_update_custom_css_post( (string) $op['after_state']['css'] );
				if ( is_wp_error( $result ) ) {
					return $result;
				}
				break;

			case 'menu.set':
				$result = self::write_menu( (array) $op['after_state']['items'] );
				if ( is_wp_error( $result ) ) {
					return $result;
				}
				break;

			case 'theme.set':
				NPVC_Theme_Settings::save( (array) $op['after_state']['settings'] );
				break;

			default:
				return new WP_Error( 'npvc_op_unknown', 'Unbekannte Operation ' . $op['op'] );
		}
		$op['status'] = 'applied';
		self::set_op(
			(int) $op['id'],
			array(
				'status'             => 'applied',
				'draft_refs'         => $op['draft_refs'],
				'after_state'        => $op['after_state'],
				'before_revision_id' => $op['before_revision_id'] ?? null,
				'after_revision_id'  => $op['after_revision_id'] ?? null,
			)
		);
		return $op;
	}

	private static function latest_revision( int $post_id ): ?int {
		$revisions = wp_get_post_revisions( $post_id, array( 'numberposts' => 1, 'fields' => 'ids' ) );
		return $revisions ? (int) reset( $revisions ) : null;
	}

	/** Verwerfen: Entwürfe dieses Changesets löschen (sie waren nie live). @return true|WP_Error */
	public static function discard( int $id ) {
		$changeset = self::get( $id );
		if ( $changeset && 'code' === $changeset['kind'] ) {
			if ( ! in_array( $changeset['status'], array( 'draft', 'failed' ), true ) ) {
				return new WP_Error( 'npvc_changeset_state', __( 'Diese Änderung kann nicht verworfen werden.', 'nextpress-vibe-coder' ), array( 'status' => 409 ) );
			}
			self::set_status( $id, 'discarded', array( 'reverted_at' => NPVC_Db::now() ) );
			return true;
		}
		if ( ! $changeset || 'draft' !== $changeset['status'] ) {
			return new WP_Error( 'npvc_changeset_state', __( 'Diese Änderung kann nicht verworfen werden.', 'nextpress-vibe-coder' ), array( 'status' => 409 ) );
		}
		foreach ( self::ops( $id ) as $op ) {
			if ( 'post.create' === $op['op'] && get_post( (int) $op['target_id'] ) && 'draft' === get_post_status( (int) $op['target_id'] ) ) {
				wp_delete_post( (int) $op['target_id'], true );
			}
		}
		foreach ( self::draft_cpts( $id ) as $cpt ) {
			wp_delete_post( $cpt, true );
		}
		self::set_status( $id, 'discarded', array( 'reverted_at' => NPVC_Db::now() ) );
		return true;
	}

	/** Rückgängig: before-Zustände in umgekehrter Reihenfolge. @return array|WP_Error */
	public static function revert( int $id, int $user_id ) {
		$changeset = self::get( $id );
		if ( $changeset && 'code' === $changeset['kind'] ) {
			return NPVC_Components::revert( $changeset, $user_id );
		}
		if ( ! $changeset || 'applied' !== $changeset['status'] ) {
			return new WP_Error( 'npvc_changeset_state', __( 'Nur übernommene Änderungen können rückgängig gemacht werden.', 'nextpress-vibe-coder' ), array( 'status' => 409 ) );
		}
		$ops      = self::ops( $id );
		$conflict = self::revert_conflict( $changeset, $ops );
		if ( $conflict ) {
			return new WP_Error( 'npvc_conflict', $conflict, array( 'status' => 409 ) );
		}
		self::suspend_revalidate();
		foreach ( array_reverse( $ops ) as $op ) {
			if ( 'applied' === $op['status'] ) {
				self::revert_op( $op );
			}
		}
		self::resume_revalidate();
		self::set_status(
			$id,
			'reverted',
			array(
				'reverted_at' => NPVC_Db::now(),
				'reverted_by' => $user_id,
			)
		);
		NPVC_Revalidate::now();
		return self::summary( $id );
	}

	/** @return string|null Meldung, falls Rückgängig nicht sicher möglich ist. */
	private static function revert_conflict( array $changeset, array $ops ): ?string {
		global $wpdb;
		foreach ( $ops as $op ) {
			// Spätere übernommene Changesets an denselben Objekten.
			$later = (int) $wpdb->get_var( // phpcs:ignore
				$wpdb->prepare(
					'SELECT COUNT(*) FROM ' . NPVC_Db::table( 'changeset_ops' ) . ' o INNER JOIN ' . NPVC_Db::table( 'changesets' ) . " c ON c.id = o.changeset_id WHERE c.status = 'applied' AND c.id > %d AND o.target_type = %s AND COALESCE(o.target_id, 0) = %d", // phpcs:ignore
					(int) $changeset['id'],
					$op['target_type'],
					(int) $op['target_id']
				)
			);
			if ( $later ) {
				return __( 'Eine spätere Änderung betrifft dieselben Inhalte. Bitte zuerst die spätere Änderung rückgängig machen oder im Chat eine neue Änderung zum Wiederherstellen anfordern.', 'nextpress-vibe-coder' );
			}
			if ( in_array( $op['op'], array( 'post.create', 'post.update' ), true ) && isset( $op['after_state']['content_hash'] ) ) {
				$post = get_post( (int) $op['target_id'] );
				if ( $post && 'trash' !== $post->post_status && md5( $post->post_content ) !== $op['after_state']['content_hash'] ) {
					return sprintf( __( '„%s“ wurde nach dem Übernehmen im Editor geändert. Rückgängig würde diese Änderungen überschreiben; bitte im Chat eine neue Änderung anfordern.', 'nextpress-vibe-coder' ), $post->post_title );
				}
			}
			if ( 'css.set' === $op['op'] && (string) wp_get_custom_css() !== (string) $op['after_state']['css'] ) {
				return __( 'Das zusätzliche CSS wurde inzwischen geändert.', 'nextpress-vibe-coder' );
			}
		}
		return null;
	}

	private static function revert_op( array $op ): void {
		switch ( $op['op'] ) {
			case 'post.create':
				if ( get_post( (int) $op['target_id'] ) ) {
					wp_trash_post( (int) $op['target_id'] );
				}
				self::unpublish_cpts( (array) ( $op['draft_refs']['published'] ?? array() ) );
				break;
			case 'post.update':
				$post = get_post( (int) $op['target_id'] );
				if ( $post ) {
					if ( 'trash' === $post->post_status ) {
						wp_untrash_post( $post->ID );
					}
					$before = $op['before_state'];
					$args   = array( 'ID' => $post->ID );
					foreach ( self::POST_FIELDS as $key ) {
						if ( array_key_exists( $key, (array) ( $op['after_state']['fields'] ?? array() ) ) ) {
							$args[ $key ] = $before[ $key ];
						}
					}
					if ( isset( $op['after_state']['status'] ) ) {
						$args['post_status'] = $before['post_status'];
					}
					if ( 'page' !== $post->post_type ) {
						unset( $args['page_template'] );
					}
					wp_update_post( wp_slash( $args ) );
				}
				self::unpublish_cpts( (array) ( $op['draft_refs']['published'] ?? array() ) );
				break;
			case 'seo.set':
				update_post_meta( (int) $op['target_id'], '_yoast_wpseo_title', wp_slash( (string) ( $op['before_state']['title'] ?? '' ) ) );
				update_post_meta( (int) $op['target_id'], '_yoast_wpseo_metadesc', wp_slash( (string) ( $op['before_state']['description'] ?? '' ) ) );
				break;
			case 'media.alt':
				update_post_meta( (int) $op['target_id'], '_wp_attachment_image_alt', wp_slash( (string) $op['before_state']['alt'] ) );
				break;
			case 'css.set':
				wp_update_custom_css_post( (string) $op['before_state']['css'] );
				break;
			case 'menu.set':
				self::write_menu( (array) $op['before_state']['items'] );
				break;
			case 'theme.set':
				NPVC_Theme_Settings::save( (array) $op['before_state']['settings'] );
				break;
		}
		self::set_op( (int) $op['id'], array( 'status' => 'reverted' ) );
	}

	/* ------------------------------------------------------------------ */
	/* Revalidate bündeln                                                  */
	/* ------------------------------------------------------------------ */

	private static $suspended = false;

	/** Beim Übernehmen nicht für jeden einzelnen Statuswechsel revalidieren (Theme-Hook), sondern einmal am Ende. */
	private static function suspend_revalidate(): void {
		if ( function_exists( 'headless_revalidate' ) && false !== has_action( 'transition_post_status', 'headless_revalidate' ) ) {
			remove_action( 'transition_post_status', 'headless_revalidate', 10 );
			self::$suspended = true;
		}
	}

	private static function resume_revalidate(): void {
		if ( self::$suspended ) {
			add_action( 'transition_post_status', 'headless_revalidate', 10, 3 );
			self::$suspended = false;
		}
	}

	/* ------------------------------------------------------------------ */
	/* Zusammenfassung (deterministisch, nicht von der AI)                 */
	/* ------------------------------------------------------------------ */

	public static function summary( int $id ): ?array {
		$changeset = self::get( $id );
		if ( ! $changeset ) {
			return null;
		}
		if ( 'code' === $changeset['kind'] ) {
			return NPVC_Components::summary( $changeset );
		}
		$items = array();
		foreach ( self::ops( $id ) as $op ) {
			$items[] = self::describe_op( $changeset, $op );
		}
		return array(
			'id'        => (int) $changeset['id'],
			'kind'      => 'content',
			'status'    => (string) $changeset['status'],
			'createdAt' => (string) $changeset['created_at'],
			'appliedAt' => $changeset['applied_at'],
			'error'     => $changeset['error_message'],
			'items'     => $items,
		);
	}

	private static function post_label( WP_Post $post ): string {
		return 'page' === $post->post_type ? __( 'Seite', 'nextpress-vibe-coder' ) : __( 'Beitrag', 'nextpress-vibe-coder' );
	}

	private static function describe_op( array $changeset, array $op ): array {
		$item = array(
			'op'     => $op['op'],
			'status' => $op['status'],
		);
		switch ( $op['op'] ) {
			case 'post.create':
			case 'post.update':
				$post = get_post( (int) $op['target_id'] );
				if ( ! $post ) {
					$item['title'] = __( 'Gelöschter Beitrag', 'nextpress-vibe-coder' );
					break;
				}
				$fields  = 'post.create' === $op['op'] ? self::live_fields( $post ) : array_merge( $op['before_state'], (array) ( $op['after_state']['fields'] ?? array() ) );
				$status  = $op['after_state']['status'] ?? null;
				$details = array();
				if ( 'post.create' === $op['op'] ) {
					$item['title'] = sprintf( __( 'Neue %1$s „%2$s“', 'nextpress-vibe-coder' ), self::post_label( $post ), $fields['post_title'] );
					$details[]     = 'draft' === $status ? __( 'bleibt nach dem Übernehmen ein Entwurf', 'nextpress-vibe-coder' ) : __( 'wird beim Übernehmen veröffentlicht', 'nextpress-vibe-coder' );
				} else {
					$item['title'] = sprintf( __( '%1$s „%2$s“ ändern', 'nextpress-vibe-coder' ), self::post_label( $post ), $op['before_state']['post_title'] );
					$labels        = array(
						'post_title'    => __( 'Titel', 'nextpress-vibe-coder' ),
						'post_name'     => __( 'Adresse (Slug)', 'nextpress-vibe-coder' ),
						'post_excerpt'  => __( 'Kurzfassung', 'nextpress-vibe-coder' ),
						'post_content'  => __( 'Inhalt', 'nextpress-vibe-coder' ),
						'page_template' => __( 'Template', 'nextpress-vibe-coder' ),
					);
					$changed = array();
					foreach ( (array) ( $op['after_state']['fields'] ?? array() ) as $key => $value ) {
						if ( ( $op['before_state'][ $key ] ?? null ) !== $value && isset( $labels[ $key ] ) ) {
							$changed[] = $labels[ $key ];
						}
					}
					if ( $changed ) {
						$details[] = __( 'Geändert:', 'nextpress-vibe-coder' ) . ' ' . implode( ', ', $changed );
					}
					if ( isset( $fields['post_title'] ) && $fields['post_title'] !== $op['before_state']['post_title'] ) {
						$details[] = sprintf( __( 'Neuer Titel: „%s“', 'nextpress-vibe-coder' ), $fields['post_title'] );
					}
					if ( 'trash' === $status ) {
						$details[] = __( 'wird in den Papierkorb verschoben', 'nextpress-vibe-coder' );
					} elseif ( $status && $status !== $op['before_state']['post_status'] ) {
						$details[] = 'publish' === $status ? __( 'wird veröffentlicht', 'nextpress-vibe-coder' ) : __( 'wird auf Entwurf gesetzt', 'nextpress-vibe-coder' );
					}
				}
				if ( NPVC_Page_Editor::available() ) {
					$editor  = new NPVC_Page_Editor( (string) $fields['post_content'], (int) $changeset['id'] );
					$outline = $editor->outline();
					if ( $outline ) {
						$details[] = sprintf( _n( '%1$d Block: %2$s', '%1$d Blöcke: %2$s', count( $outline ), 'nextpress-vibe-coder' ), count( $outline ), implode( ', ', $outline ) );
					}
				}
				$item['details'] = $details;
				$item['postId']  = $post->ID;
				$item['type']    = $post->post_type;
				$item['link']    = 'publish' === $post->post_status ? (string) get_permalink( $post ) : '';
				break;

			case 'seo.set':
				$post            = get_post( (int) $op['target_id'] );
				$item['title']   = sprintf( __( 'SEO für „%s“', 'nextpress-vibe-coder' ), $post ? $post->post_title : '#' . $op['target_id'] );
				$item['details'] = array_values(
					array_filter(
						array(
							'' !== (string) ( $op['after_state']['title'] ?? '' ) ? sprintf( __( 'Titel: %s', 'nextpress-vibe-coder' ), $op['after_state']['title'] ) : '',
							'' !== (string) ( $op['after_state']['description'] ?? '' ) ? sprintf( __( 'Beschreibung: %s', 'nextpress-vibe-coder' ), $op['after_state']['description'] ) : '',
						)
					)
				);
				break;

			case 'media.alt':
				$item['title']   = sprintf( __( 'Alternativtext für Bild „%s“', 'nextpress-vibe-coder' ), get_the_title( (int) $op['target_id'] ) );
				$item['details'] = array( (string) $op['after_state']['alt'] );
				break;

			case 'css.set':
				$before          = substr_count( trim( (string) $op['before_state']['css'] ), "\n" ) + ( '' === trim( (string) $op['before_state']['css'] ) ? 0 : 1 );
				$after           = substr_count( trim( (string) $op['after_state']['css'] ), "\n" ) + ( '' === trim( (string) $op['after_state']['css'] ) ? 0 : 1 );
				$item['title']   = __( 'Zusätzliches CSS ändern', 'nextpress-vibe-coder' );
				$item['details'] = array( sprintf( __( '%1$d → %2$d Zeilen', 'nextpress-vibe-coder' ), $before, $after ) );
				break;

			case 'menu.set':
				$titles          = array_map( static fn( $i ) => (string) ( $i['title'] ?? '' ), (array) $op['after_state']['items'] );
				$item['title']   = __( 'Hauptmenü ändern', 'nextpress-vibe-coder' );
				$item['details'] = array( implode( ' · ', $titles ) );
				break;

			case 'theme.set':
				$item['title']   = __( 'Design-Einstellungen ändern (Farben, Schriftgrößen)', 'nextpress-vibe-coder' );
				$item['details'] = NPVC_Theme_Settings::diff( (array) $op['before_state']['settings'], (array) $op['after_state']['settings'] );
				break;
		}
		return $item;
	}

	/* ------------------------------------------------------------------ */
	/* Aufräumen                                                           */
	/* ------------------------------------------------------------------ */

	/** Draft-CPTs verworfener/rückgängig gemachter Changesets nach 7 Tagen löschen. */
	public static function gc(): void {
		global $wpdb;
		$ids = (array) $wpdb->get_col( // phpcs:ignore
			$wpdb->prepare( 'SELECT id FROM ' . NPVC_Db::table( 'changesets' ) . " WHERE status IN ('discarded','reverted') AND reverted_at < %s", gmdate( 'Y-m-d H:i:s', time() - 7 * DAY_IN_SECONDS ) ) // phpcs:ignore
		);
		foreach ( $ids as $id ) {
			foreach ( self::draft_cpts( (int) $id ) as $cpt ) {
				wp_delete_post( $cpt, true );
			}
		}
	}
}
