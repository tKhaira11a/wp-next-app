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
 * Nachvollziehbarkeit für Admins (ARCHITECTURE §4):
 *  - Vibe-Coder → Verlauf: alle Changesets (wer, wann, Status, Operationen), Rückgängig.
 *  - Vibe-Coder → Block-Daten: Block-CPTs read-only mit referenzierenden Seiten und Waisen-Filter.
 *  - Spalte „Vibe-Coder“ in den Listen von Seiten und Beiträgen.
 */
final class NPVC_History_Admin {

	const HISTORY_PAGE = 'nextpress-vibe-coder-history';
	const BLOCKS_PAGE  = 'nextpress-vibe-coder-blocks';

	public static function init(): void {
		add_action( 'admin_menu', array( __CLASS__, 'menu' ), 20 );
		add_action( 'admin_post_npvc_revert', array( __CLASS__, 'handle_revert' ) );
		foreach ( array( 'pages', 'posts' ) as $type ) {
			add_filter( "manage_{$type}_columns", array( __CLASS__, 'add_column' ) );
			add_action( "manage_{$type}_custom_column", array( __CLASS__, 'render_column' ), 10, 2 );
		}
	}

	public static function menu(): void {
		add_submenu_page( NPVC_CHAT_PAGE, __( 'Vibe-Coder-Verlauf', 'nextpress-vibe-coder' ), __( 'Verlauf', 'nextpress-vibe-coder' ), 'manage_options', self::HISTORY_PAGE, array( __CLASS__, 'render_history' ) );
		add_submenu_page( NPVC_CHAT_PAGE, __( 'Block-Daten', 'nextpress-vibe-coder' ), __( 'Block-Daten', 'nextpress-vibe-coder' ), 'manage_options', self::BLOCKS_PAGE, array( __CLASS__, 'render_blocks' ) );
	}

	public static function add_column( array $columns ): array {
		$columns['npvc'] = __( 'Vibe-Coder', 'nextpress-vibe-coder' );
		return $columns;
	}

	public static function render_column( string $column, int $post_id ): void {
		if ( 'npvc' !== $column ) {
			return;
		}
		$changeset = (int) get_post_meta( $post_id, NPVC_Changesets::META_CHANGESET, true );
		if ( $changeset ) {
			printf(
				'<a href="%s">%s</a>',
				esc_url( admin_url( 'admin.php?page=' . self::HISTORY_PAGE . '#npvc-cs-' . $changeset ) ),
				esc_html( sprintf( __( 'Erstellt (Änderung #%d)', 'nextpress-vibe-coder' ), $changeset ) )
			);
		}
	}

	private static function status_label( string $status ): string {
		$labels = array(
			'draft'     => __( 'Entwurf', 'nextpress-vibe-coder' ),
			'applying'  => __( 'Wird übernommen', 'nextpress-vibe-coder' ),
			'applied'   => __( 'Übernommen', 'nextpress-vibe-coder' ),
			'discarded' => __( 'Verworfen', 'nextpress-vibe-coder' ),
			'reverted'  => __( 'Rückgängig gemacht', 'nextpress-vibe-coder' ),
			'failed'    => __( 'Fehlgeschlagen', 'nextpress-vibe-coder' ),
		);
		return $labels[ $status ] ?? $status;
	}

	public static function render_history(): void {
		if ( ! current_user_can( 'manage_options' ) ) {
			wp_die( esc_html__( 'Keine Berechtigung.', 'nextpress-vibe-coder' ), 403 );
		}
		global $wpdb;
		$rows = (array) $wpdb->get_results( 'SELECT * FROM ' . NPVC_Db::table( 'changesets' ) . ' ORDER BY id DESC LIMIT 200', ARRAY_A ); // phpcs:ignore
		?>
		<div class="wrap npvc-history">
			<h1><?php esc_html_e( 'Vibe-Coder-Verlauf', 'nextpress-vibe-coder' ); ?></h1>
			<?php if ( isset( $_GET['npvc_msg'] ) ) : // phpcs:ignore ?>
				<div class="notice notice-info"><p><?php echo esc_html( sanitize_text_field( wp_unslash( $_GET['npvc_msg'] ) ) ); // phpcs:ignore ?></p></div>
			<?php endif; ?>
			<table class="widefat striped">
				<thead><tr>
					<th>#</th>
					<th><?php esc_html_e( 'Wer', 'nextpress-vibe-coder' ); ?></th>
					<th><?php esc_html_e( 'Erstellt (UTC)', 'nextpress-vibe-coder' ); ?></th>
					<th><?php esc_html_e( 'Status', 'nextpress-vibe-coder' ); ?></th>
					<th><?php esc_html_e( 'Änderungen', 'nextpress-vibe-coder' ); ?></th>
					<th></th>
				</tr></thead>
				<tbody>
				<?php if ( ! $rows ) : ?>
					<tr><td colspan="6"><?php esc_html_e( 'Noch keine Änderungen.', 'nextpress-vibe-coder' ); ?></td></tr>
				<?php endif; ?>
				<?php
				foreach ( $rows as $row ) :
					$summary = NPVC_Changesets::summary( (int) $row['id'] );
					if ( ! $summary || ! $summary['items'] ) {
						continue;
					}
					$user = get_userdata( (int) $row['user_id'] );
					?>
					<tr id="npvc-cs-<?php echo (int) $row['id']; ?>">
						<td><?php echo (int) $row['id']; ?></td>
						<td><?php echo esc_html( $user ? $user->display_name : '#' . $row['user_id'] ); ?></td>
						<td><?php echo esc_html( $row['created_at'] ); ?><?php echo $row['applied_at'] ? '<br><small>' . esc_html( sprintf( __( 'übernommen %s', 'nextpress-vibe-coder' ), $row['applied_at'] ) ) . '</small>' : ''; ?></td>
						<td><?php echo esc_html( self::status_label( (string) $row['status'] ) ); ?></td>
						<td>
							<ul class="npvc-history__ops">
							<?php foreach ( $summary['items'] as $item ) : ?>
								<li>
									<strong><?php echo esc_html( (string) ( $item['title'] ?? $item['op'] ) ); ?></strong>
									<?php if ( ! empty( $item['postId'] ) && get_post( (int) $item['postId'] ) ) : ?>
										– <a href="<?php echo esc_url( (string) get_edit_post_link( (int) $item['postId'] ) ); ?>"><?php esc_html_e( 'bearbeiten', 'nextpress-vibe-coder' ); ?></a>
									<?php endif; ?>
									<?php foreach ( (array) ( $item['details'] ?? array() ) as $detail ) : ?>
										<br><small><?php echo esc_html( (string) $detail ); ?></small>
									<?php endforeach; ?>
								</li>
							<?php endforeach; ?>
							</ul>
						</td>
						<td>
							<?php if ( 'applied' === $row['status'] ) : ?>
								<form method="post" action="<?php echo esc_url( admin_url( 'admin-post.php' ) ); ?>">
									<input type="hidden" name="action" value="npvc_revert">
									<input type="hidden" name="changeset" value="<?php echo (int) $row['id']; ?>">
									<?php wp_nonce_field( 'npvc_revert_' . (int) $row['id'] ); ?>
									<button class="button"><?php esc_html_e( 'Rückgängig', 'nextpress-vibe-coder' ); ?></button>
								</form>
							<?php endif; ?>
						</td>
					</tr>
				<?php endforeach; ?>
				</tbody>
			</table>
		</div>
		<?php
	}

	public static function handle_revert(): void {
		$id = isset( $_POST['changeset'] ) ? (int) $_POST['changeset'] : 0; // phpcs:ignore
		if ( ! current_user_can( 'manage_options' ) || ! check_admin_referer( 'npvc_revert_' . $id ) ) {
			wp_die( esc_html__( 'Keine Berechtigung.', 'nextpress-vibe-coder' ), 403 );
		}
		$result  = NPVC_Changesets::revert( $id, get_current_user_id() );
		$message = is_wp_error( $result ) ? $result->get_error_message() : sprintf(
			/* translators: %d: Nummer der Änderung */
			'reverting' === ( $result['status'] ?? '' ) ? __( 'Änderung #%d wird zurückgenommen (der Build-Dienst schaltet auf die vorherige Version um).', 'nextpress-vibe-coder' ) : __( 'Änderung #%d wurde rückgängig gemacht.', 'nextpress-vibe-coder' ),
			$id
		);
		$changeset = is_wp_error( $result ) ? null : NPVC_Changesets::get( $id );
		if ( $changeset && (int) $changeset['conversation_id'] > 0 && 'code' !== $changeset['kind'] ) {
			NPVC_Runs::add_message( (int) $changeset['conversation_id'], null, 'system_note', array( array( 'type' => 'changeset_event', 'changesetId' => $id, 'event' => 'reverted' ) ) );
		}
		wp_safe_redirect( add_query_arg( 'npvc_msg', rawurlencode( $message ), admin_url( 'admin.php?page=' . self::HISTORY_PAGE ) ) );
		exit;
	}

	public static function render_blocks(): void {
		if ( ! current_user_can( 'manage_options' ) ) {
			wp_die( esc_html__( 'Keine Berechtigung.', 'nextpress-vibe-coder' ), 403 );
		}
		if ( ! class_exists( 'NextPress_Component_Registry' ) ) {
			echo '<div class="wrap"><p>' . esc_html__( 'Das NextPress-Block-Plugin ist nicht aktiv.', 'nextpress-vibe-coder' ) . '</p></div>';
			return;
		}
		$orphans_only = ! empty( $_GET['orphans'] ); // phpcs:ignore
		$types        = array();
		foreach ( NextPress_Component_Registry::instance()->all() as $component ) {
			$types[ $component['cpt']['slug'] ] = $component['displayName'];
		}

		// Rückwärtsindex: welche Seite referenziert welche CPT-ID (aus den Block-Attributen cptId).
		$index = array();
		$posts = get_posts(
			array(
				'post_type'      => array( 'page', 'post' ),
				'post_status'    => array( 'publish', 'draft', 'pending', 'private', 'future' ),
				'posts_per_page' => -1,
				's'              => '',
			)
		);
		foreach ( $posts as $post ) {
			foreach ( NPVC_Changesets::referenced_cpt_ids( $post->post_content ) as $cpt_id ) {
				$index[ $cpt_id ][] = $post;
			}
		}
		// Kind-CPTs werden über die ID-Listen der Eltern referenziert.
		$cpts = get_posts(
			array(
				'post_type'      => array_keys( $types ),
				'post_status'    => array( 'publish', 'draft' ),
				'posts_per_page' => 500,
				'orderby'        => 'ID',
				'order'          => 'DESC',
			)
		);
		?>
		<div class="wrap npvc-blocks">
			<h1><?php esc_html_e( 'Block-Daten', 'nextpress-vibe-coder' ); ?></h1>
			<p><?php esc_html_e( 'Datensätze der Komponenten-Blöcke (nur lesen). Bearbeitet werden sie über den Seiten-Editor oder den Vibe-Coder-Chat.', 'nextpress-vibe-coder' ); ?></p>
			<p>
				<a href="<?php echo esc_url( admin_url( 'admin.php?page=' . self::BLOCKS_PAGE ) ); ?>" class="<?php echo $orphans_only ? '' : 'current'; ?>"><?php esc_html_e( 'Alle', 'nextpress-vibe-coder' ); ?></a> |
				<a href="<?php echo esc_url( admin_url( 'admin.php?page=' . self::BLOCKS_PAGE . '&orphans=1' ) ); ?>" class="<?php echo $orphans_only ? 'current' : ''; ?>"><?php esc_html_e( 'Ohne Seite (Waisen)', 'nextpress-vibe-coder' ); ?></a>
			</p>
			<table class="widefat striped">
				<thead><tr>
					<th>ID</th>
					<th><?php esc_html_e( 'Komponente', 'nextpress-vibe-coder' ); ?></th>
					<th><?php esc_html_e( 'Status', 'nextpress-vibe-coder' ); ?></th>
					<th><?php esc_html_e( 'Verwendet auf', 'nextpress-vibe-coder' ); ?></th>
					<th><?php esc_html_e( 'Vibe-Coder', 'nextpress-vibe-coder' ); ?></th>
				</tr></thead>
				<tbody>
				<?php
				foreach ( $cpts as $cpt ) :
					$used = $index[ $cpt->ID ] ?? array();
					if ( $orphans_only && $used ) {
						continue;
					}
					$changeset = (int) get_post_meta( $cpt->ID, NPVC_Changesets::META_CHANGESET, true );
					?>
					<tr>
						<td><?php echo (int) $cpt->ID; ?></td>
						<td><?php echo esc_html( $types[ $cpt->post_type ] ?? $cpt->post_type ); ?></td>
						<td><?php echo esc_html( $cpt->post_status ); ?></td>
						<td>
							<?php
							$links = array();
							foreach ( $used as $post ) {
								$links[] = '<a href="' . esc_url( (string) get_edit_post_link( $post->ID ) ) . '">' . esc_html( $post->post_title ) . '</a>';
							}
							echo $links ? wp_kses_post( implode( ', ', $links ) ) : '<em>' . esc_html__( 'keine', 'nextpress-vibe-coder' ) . '</em>';
							?>
						</td>
						<td><?php echo $changeset ? '#' . (int) $changeset : ''; ?></td>
					</tr>
				<?php endforeach; ?>
				</tbody>
			</table>
		</div>
		<?php
	}
}
