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
 * Vibe-Coder → Komponenten (M5), nur mit CAP_COMPONENTS (Vibe-Coder-Admin, Administrator):
 *  - Build-Status und letzte Builds, Rückgängig für den letzten Build;
 *  - Komponenten mit Verwendung, Entfernen hochgeladener Komponenten (Build ohne die Komponente);
 *  - npm-Pakete: Basisliste und vom Admin freigegebene Pakete (exakte Version), Freigabe und Entzug.
 * Aktionen laufen über admin-post.php mit Nonce und Capability-Prüfung.
 */
final class NPVC_Component_Admin {

	const PAGE    = 'nextpress-vibe-coder-components';
	const ACTIONS = array( 'npvc_component_remove', 'npvc_component_revert', 'npvc_package_add', 'npvc_package_remove' );

	public static function init(): void {
		add_action( 'admin_menu', array( __CLASS__, 'menu' ), 15 );
		add_action( 'admin_post_npvc_component_remove', array( __CLASS__, 'handle_remove' ) );
		add_action( 'admin_post_npvc_component_revert', array( __CLASS__, 'handle_revert' ) );
		add_action( 'admin_post_npvc_package_add', array( __CLASS__, 'handle_package_add' ) );
		add_action( 'admin_post_npvc_package_remove', array( __CLASS__, 'handle_package_remove' ) );
	}

	public static function menu(): void {
		add_submenu_page( NPVC_CHAT_PAGE, __( 'Komponenten', 'nextpress-vibe-coder' ), __( 'Komponenten', 'nextpress-vibe-coder' ), NPVC_Roles::CAP_COMPONENTS, self::PAGE, array( __CLASS__, 'render' ) );
	}

	public static function url( array $args = array() ): string {
		return add_query_arg( $args, admin_url( 'admin.php?page=' . self::PAGE ) );
	}

	/* ------------------------------------------------------------------ */
	/* Seite                                                               */
	/* ------------------------------------------------------------------ */

	public static function render(): void {
		if ( ! current_user_can( NPVC_Roles::CAP_COMPONENTS ) ) {
			wp_die( esc_html__( 'Keine Berechtigung.', 'nextpress-vibe-coder' ), 403 );
		}
		$active   = NPVC_Components::active_job();
		$uploaded = NPVC_Components::uploaded_components();
		$builtin  = NPVC_Components::existing_slugs()['builtin'];
		?>
		<div class="wrap npvc-components-admin">
			<h1><?php esc_html_e( 'Komponenten', 'nextpress-vibe-coder' ); ?></h1>
			<?php self::render_notice(); ?>
			<?php if ( ! NPVC_Builder_Client::configured() ) : ?>
				<div class="notice notice-warning"><p><?php esc_html_e( 'Der Build-Dienst (vibe-builder) ist nicht eingerichtet. Komponenten können nicht gebaut oder entfernt werden.', 'nextpress-vibe-coder' ); ?></p></div>
			<?php endif; ?>

			<h2><?php esc_html_e( 'Build-Status', 'nextpress-vibe-coder' ); ?></h2>
			<?php if ( $active ) : ?>
				<p class="npvc-components-admin__active" data-job="<?php echo (int) $active['id']; ?>">
					<span class="spinner is-active" style="float:none;margin:0 6px 0 0"></span>
					<?php
					/* translators: 1: Job-Nummer, 2: Status-Meldung */
					echo esc_html( sprintf( __( 'Build #%1$d läuft: %2$s', 'nextpress-vibe-coder' ), (int) $active['id'], (string) $active['message'] ) );
					?>
					– <a href="<?php echo esc_url( self::url() ); ?>"><?php esc_html_e( 'aktualisieren', 'nextpress-vibe-coder' ); ?></a>
				</p>
			<?php else : ?>
				<p><?php esc_html_e( 'Kein Build aktiv.', 'nextpress-vibe-coder' ); ?></p>
			<?php endif; ?>
			<?php self::render_jobs( (bool) $active ); ?>

			<h2><?php esc_html_e( 'Komponenten', 'nextpress-vibe-coder' ); ?></h2>
			<p class="description"><?php esc_html_e( 'Hochgeladene Komponenten lassen sich entfernen, sobald ihr Block auf keiner Seite, in keinem Beitrag und in keinem Entwurf mehr vorkommt. Das Entfernen baut die Website ohne die Komponente neu (einige Minuten) und lässt sich danach rückgängig machen.', 'nextpress-vibe-coder' ); ?></p>
			<table class="widefat striped">
				<thead><tr>
					<th><?php esc_html_e( 'Komponente', 'nextpress-vibe-coder' ); ?></th>
					<th><?php esc_html_e( 'Block', 'nextpress-vibe-coder' ); ?></th>
					<th><?php esc_html_e( 'Herkunft', 'nextpress-vibe-coder' ); ?></th>
					<th><?php esc_html_e( 'Verwendet in', 'nextpress-vibe-coder' ); ?></th>
					<th></th>
				</tr></thead>
				<tbody>
				<?php foreach ( self::all_components() as $component ) : ?>
					<?php
					$slug      = (string) $component['slug'];
					$is_upload = isset( $uploaded[ $slug ] );
					$usage     = NPVC_Components::component_usage( (string) $component['blockName'] );
					?>
					<tr>
						<td><strong><?php echo esc_html( (string) ( $component['displayName'] ?? $slug ) ); ?></strong><br><code><?php echo esc_html( $slug ); ?></code></td>
						<td><code><?php echo esc_html( (string) $component['blockName'] ); ?></code></td>
						<td><?php echo $is_upload ? esc_html__( 'hochgeladen', 'nextpress-vibe-coder' ) : esc_html__( 'mitgeliefert', 'nextpress-vibe-coder' ); ?></td>
						<td>
							<?php if ( ! $usage ) : ?>
								–
							<?php else : ?>
								<?php foreach ( array_slice( $usage, 0, 5 ) as $use ) : ?>
									<?php $link = current_user_can( 'edit_post', $use['id'] ) ? get_edit_post_link( $use['id'] ) : ''; ?>
									<?php echo $link ? '<a href="' . esc_url( $link ) . '">' . esc_html( $use['title'] ) . '</a>' : esc_html( $use['title'] ); ?>
									<small>(<?php echo esc_html( $use['status'] ); ?>)</small><br>
								<?php endforeach; ?>
								<?php if ( count( $usage ) > 5 ) : ?>
									<?php /* translators: %d: Anzahl */ ?>
									<small><?php echo esc_html( sprintf( __( 'und %d weitere', 'nextpress-vibe-coder' ), count( $usage ) - 5 ) ); ?></small>
								<?php endif; ?>
							<?php endif; ?>
						</td>
						<td>
							<?php if ( $is_upload ) : ?>
								<form method="post" action="<?php echo esc_url( admin_url( 'admin-post.php' ) ); ?>" onsubmit="return confirm(<?php echo esc_attr( wp_json_encode( __( 'Komponente entfernen und die Website neu bauen?', 'nextpress-vibe-coder' ) ) ); ?>);">
									<input type="hidden" name="action" value="npvc_component_remove">
									<input type="hidden" name="slug" value="<?php echo esc_attr( $slug ); ?>">
									<?php wp_nonce_field( 'npvc_component_remove_' . $slug ); ?>
									<button class="button" <?php disabled( $usage || $active ); ?>><?php esc_html_e( 'Entfernen', 'nextpress-vibe-coder' ); ?></button>
								</form>
							<?php endif; ?>
						</td>
					</tr>
				<?php endforeach; ?>
				</tbody>
			</table>

			<h2><?php esc_html_e( 'Komponenten-Pakete prüfen', 'nextpress-vibe-coder' ); ?></h2>
			<p class="description"><?php esc_html_e( 'Pakete nach dem Vertrag (docs/vibe-coder/COMPONENT-PACKAGE-SPEC.md) lassen sich vor dem Hochladen lokal mit „npm run vibe:validate“ prüfen. Der Snapshot enthält den Systemstand dieser Instanz (Komponenten, freigegebene npm-Pakete), aber keine Zugangsdaten und keine Inhalte.', 'nextpress-vibe-coder' ); ?></p>
			<p>
				<a class="button" href="<?php echo esc_url( add_query_arg( '_wpnonce', wp_create_nonce( 'wp_rest' ), rest_url( 'nextpress-vibe/v1/package-snapshot' ) ) ); ?>" download="nextpress-snapshot.json"><?php esc_html_e( 'Snapshot für den lokalen Validator herunterladen', 'nextpress-vibe-coder' ); ?></a>
				<code>npm run vibe:validate -- paket.zip --snapshot nextpress-snapshot.json</code>
			</p>

			<?php self::render_packages(); ?>
		</div>
		<?php
	}

	/** Mitgelieferte und hochgeladene Komponenten aus der Registry (ohne Kind-Komponenten-Sonderfälle). */
	private static function all_components(): array {
		if ( ! class_exists( 'NextPress_Component_Registry' ) ) {
			return array();
		}
		$list = array_values( NextPress_Component_Registry::instance()->all() );
		usort( $list, static fn( $a, $b ) => ( empty( $a['__release'] ) <=> empty( $b['__release'] ) ) ?: strcmp( (string) $a['slug'], (string) $b['slug'] ) );
		return $list;
	}

	private static function render_notice(): void {
		if ( ! isset( $_GET['npvc_msg'] ) ) { // phpcs:ignore WordPress.Security.NonceVerification
			return;
		}
		$type = isset( $_GET['npvc_type'] ) && 'error' === $_GET['npvc_type'] ? 'error' : 'success'; // phpcs:ignore WordPress.Security.NonceVerification
		$msg  = sanitize_textarea_field( wp_unslash( $_GET['npvc_msg'] ) ); // phpcs:ignore WordPress.Security.NonceVerification
		printf( '<div class="notice notice-%1$s"><p>%2$s</p></div>', esc_attr( $type ), nl2br( esc_html( $msg ) ) );
	}

	private static function render_jobs( bool $busy ): void {
		global $wpdb;
		$jobs = (array) $wpdb->get_results( 'SELECT * FROM ' . NPVC_Db::table( 'build_jobs' ) . ' ORDER BY id DESC LIMIT 10', ARRAY_A ); // phpcs:ignore
		if ( ! $jobs ) {
			return;
		}
		$last_ok = null;
		foreach ( $jobs as $job ) {
			if ( 'succeeded' === $job['status'] ) {
				$last_ok = $job;
				break;
			}
		}
		$kinds = array(
			'deploy'   => __( 'Build', 'nextpress-vibe-coder' ),
			'rollback' => __( 'Rücknahme', 'nextpress-vibe-coder' ),
			'rebuild'  => __( 'Neuaufbau', 'nextpress-vibe-coder' ),
		);
		?>
		<table class="widefat striped" style="margin-top:8px">
			<thead><tr>
				<th>#</th>
				<th><?php esc_html_e( 'Art', 'nextpress-vibe-coder' ); ?></th>
				<th><?php esc_html_e( 'Änderung', 'nextpress-vibe-coder' ); ?></th>
				<th><?php esc_html_e( 'Status', 'nextpress-vibe-coder' ); ?></th>
				<th><?php esc_html_e( 'Wer / wann (UTC)', 'nextpress-vibe-coder' ); ?></th>
				<th></th>
			</tr></thead>
			<tbody>
			<?php foreach ( $jobs as $job ) : ?>
				<?php
				$changeset = $job['changeset_id'] ? NPVC_Changesets::get( (int) $job['changeset_id'] ) : null;
				$summary   = $changeset ? NPVC_Components::summary( $changeset ) : null;
				$user      = get_userdata( (int) $job['created_by'] );
				$payload   = (array) json_decode( (string) $job['payload'], true );
				$can_undo  = $last_ok && (int) $last_ok['id'] === (int) $job['id'] && 'deploy' === $job['kind'] && $changeset && 'applied' === $changeset['status'] && ! $busy;
				?>
				<tr>
					<td><?php echo (int) $job['id']; ?></td>
					<td><?php echo esc_html( $kinds[ $job['kind'] ] ?? $job['kind'] ); ?></td>
					<td>
						<?php if ( $summary ) : ?>
							<?php foreach ( $summary['items'] as $item ) : ?>
								<?php echo esc_html( (string) $item['title'] ); ?><br>
							<?php endforeach; ?>
						<?php elseif ( 'rebuild' === $job['kind'] ) : ?>
							<?php esc_html_e( 'Komponenten nach einem Update neu gebaut', 'nextpress-vibe-coder' ); ?>
						<?php else : ?>
							<?php echo esc_html( (string) ( $payload['message'] ?? '' ) ); ?>
						<?php endif; ?>
					</td>
					<td>
						<?php echo esc_html( (string) $job['status'] ); ?><br><small><?php echo esc_html( (string) $job['message'] ); ?></small>
						<?php if ( 'failed' === $job['status'] && '' !== (string) $job['log'] ) : ?>
							<details><summary><?php esc_html_e( 'Protokoll', 'nextpress-vibe-coder' ); ?></summary><pre style="white-space:pre-wrap;max-height:240px;overflow:auto"><?php echo esc_html( mb_substr( (string) $job['log'], -4000 ) ); ?></pre></details>
						<?php endif; ?>
					</td>
					<td><?php echo esc_html( $user ? $user->display_name : '–' ); ?><br><small><?php echo esc_html( (string) $job['created_at'] ); ?></small></td>
					<td>
						<?php if ( $can_undo ) : ?>
							<form method="post" action="<?php echo esc_url( admin_url( 'admin-post.php' ) ); ?>" onsubmit="return confirm(<?php echo esc_attr( wp_json_encode( __( 'Auf den Stand vor diesem Build zurückschalten?', 'nextpress-vibe-coder' ) ) ); ?>);">
								<input type="hidden" name="action" value="npvc_component_revert">
								<input type="hidden" name="changeset" value="<?php echo (int) $changeset['id']; ?>">
								<?php wp_nonce_field( 'npvc_component_revert_' . (int) $changeset['id'] ); ?>
								<button class="button"><?php esc_html_e( 'Rückgängig', 'nextpress-vibe-coder' ); ?></button>
							</form>
						<?php endif; ?>
					</td>
				</tr>
			<?php endforeach; ?>
			</tbody>
		</table>
		<?php
	}

	private static function render_packages(): void {
		$packages = NPVC_Components::packages();
		$base     = self::base_packages();
		?>
		<h2><?php esc_html_e( 'npm-Pakete', 'nextpress-vibe-coder' ); ?></h2>
		<p class="description">
			<?php esc_html_e( 'Komponenten dürfen nur freigegebene Pakete importieren. Die Basisliste bringt Next.js mit. Weitere Pakete installiert der Build-Dienst beim nächsten Build in genau der freigegebenen Version, ohne Installations-Skripte. Ihr Code läuft im Browser der Besucher und beim Build: nur Pakete freigeben, denen du vertraust.', 'nextpress-vibe-coder' ); ?>
		</p>
		<?php if ( $base ) : ?>
			<details><summary><?php /* translators: %d: Anzahl */ echo esc_html( sprintf( __( 'Basisliste (%d Pakete)', 'nextpress-vibe-coder' ), count( $base ) ) ); ?></summary><p><code><?php echo esc_html( implode( ', ', $base ) ); ?></code></p></details>
		<?php endif; ?>
		<table class="widefat striped" style="margin-top:8px">
			<thead><tr>
				<th><?php esc_html_e( 'Paket', 'nextpress-vibe-coder' ); ?></th>
				<th><?php esc_html_e( 'Lizenz', 'nextpress-vibe-coder' ); ?></th>
				<th><?php esc_html_e( 'Hinweise', 'nextpress-vibe-coder' ); ?></th>
				<th><?php esc_html_e( 'Freigegeben von / am (UTC)', 'nextpress-vibe-coder' ); ?></th>
				<th></th>
			</tr></thead>
			<tbody>
			<?php if ( ! $packages ) : ?>
				<tr><td colspan="5"><?php esc_html_e( 'Noch keine zusätzlichen Pakete freigegeben.', 'nextpress-vibe-coder' ); ?></td></tr>
			<?php endif; ?>
			<?php foreach ( $packages as $package ) : ?>
				<?php
				$info  = (array) ( $package['info'] ?? array() );
				$user  = get_userdata( (int) ( $package['approvedBy'] ?? 0 ) );
				$notes = self::package_notes( $info );
				?>
				<tr>
					<td><code><?php echo esc_html( $package['name'] . '@' . $package['version'] ); ?></code></td>
					<td><?php echo esc_html( (string) ( $info['license'] ?? '–' ) ); ?></td>
					<td><?php echo $notes ? esc_html( implode( ' · ', $notes ) ) : '–'; ?></td>
					<td><?php echo esc_html( $user ? $user->display_name : '–' ); ?><br><small><?php echo esc_html( (string) ( $package['approvedAt'] ?? '' ) ); ?></small></td>
					<td>
						<form method="post" action="<?php echo esc_url( admin_url( 'admin-post.php' ) ); ?>">
							<input type="hidden" name="action" value="npvc_package_remove">
							<input type="hidden" name="package" value="<?php echo esc_attr( $package['name'] ); ?>">
							<?php wp_nonce_field( 'npvc_package_remove' ); ?>
							<button class="button"><?php esc_html_e( 'Freigabe entziehen', 'nextpress-vibe-coder' ); ?></button>
						</form>
					</td>
				</tr>
			<?php endforeach; ?>
			</tbody>
		</table>
		<h3><?php esc_html_e( 'Paket freigeben', 'nextpress-vibe-coder' ); ?></h3>
		<form method="post" action="<?php echo esc_url( admin_url( 'admin-post.php' ) ); ?>">
			<input type="hidden" name="action" value="npvc_package_add">
			<?php wp_nonce_field( 'npvc_package_add' ); ?>
			<label><?php esc_html_e( 'Paketname', 'nextpress-vibe-coder' ); ?> <input type="text" name="package" required pattern="(@[a-z0-9][a-z0-9._~\-]*/)?[a-z0-9][a-z0-9._~\-]*" placeholder="date-fns"></label>
			<label><?php esc_html_e( 'Version', 'nextpress-vibe-coder' ); ?> <input type="text" name="version" required pattern="\d+\.\d+\.\d+(-[0-9A-Za-z.\-]+)?" placeholder="4.1.0" size="12"></label>
			<button class="button button-primary"><?php esc_html_e( 'Prüfen und freigeben', 'nextpress-vibe-coder' ); ?></button>
			<p class="description"><?php esc_html_e( 'Der Build-Dienst prüft das Paket in der npm-Registry (gibt es die Version, Lizenz, Peer-Abhängigkeiten). Pakete, die Next.js schon mitbringt (z. B. react), lassen sich nicht in anderer Version freigeben.', 'nextpress-vibe-coder' ); ?></p>
		</form>
		<?php
	}

	private static function package_notes( array $info ): array {
		$notes = array();
		if ( ! empty( $info['deprecated'] ) ) {
			/* translators: %s: Hinweis des Paket-Autors */
			$notes[] = sprintf( __( 'veraltet: %s', 'nextpress-vibe-coder' ), mb_substr( (string) $info['deprecated'], 0, 120 ) );
		}
		if ( ! empty( $info['dependencies'] ) ) {
			/* translators: %d: Anzahl */
			$notes[] = sprintf( _n( '%d Abhängigkeit', '%d Abhängigkeiten', count( (array) $info['dependencies'] ), 'nextpress-vibe-coder' ), count( (array) $info['dependencies'] ) );
		}
		if ( ! empty( $info['unpackedSize'] ) ) {
			$notes[] = size_format( (int) $info['unpackedSize'] );
		}
		return $notes;
	}

	/** Basisliste vom Builder (gefiltert auf installierte Pakete), Fallback: Allowlist-Datei. */
	private static function base_packages(): array {
		$status = NPVC_Builder_Client::configured() ? NPVC_Builder_Client::request( 'GET', '/status', null, 10 ) : null;
		if ( is_array( $status ) && 200 === $status['status'] && ! empty( $status['body']['basePackages'] ) ) {
			return array_map( 'strval', (array) $status['body']['basePackages'] );
		}
		return array();
	}

	/* ------------------------------------------------------------------ */
	/* Aktionen                                                            */
	/* ------------------------------------------------------------------ */

	private static function guard( string $nonce_action ): void {
		if ( ! current_user_can( NPVC_Roles::CAP_COMPONENTS ) || ! check_admin_referer( $nonce_action ) ) {
			wp_die( esc_html__( 'Keine Berechtigung.', 'nextpress-vibe-coder' ), 403 );
		}
	}

	private static function back( $result, string $success ): void {
		$error = is_wp_error( $result );
		wp_safe_redirect(
			self::url(
				array(
					'npvc_msg'  => rawurlencode( $error ? $result->get_error_message() : $success ),
					'npvc_type' => $error ? 'error' : 'success',
				)
			)
		);
		exit;
	}

	public static function handle_remove(): void {
		$slug = isset( $_POST['slug'] ) ? sanitize_key( wp_unslash( $_POST['slug'] ) ) : ''; // phpcs:ignore WordPress.Security.NonceVerification
		self::guard( 'npvc_component_remove_' . $slug );
		$user_id = get_current_user_id();
		// Eigener Changeset ohne Chat (conversation 0); der Klick ist die Bestätigung, also direkt übernehmen.
		$summary = NPVC_Components::propose_removal( 0, $user_id, $slug );
		if ( ! is_wp_error( $summary ) ) {
			$changeset = NPVC_Changesets::get( (int) $summary['id'] );
			$summary   = NPVC_Components::apply( $changeset, $user_id );
			if ( is_wp_error( $summary ) ) {
				NPVC_Changesets::discard( (int) $changeset['id'] );
			}
		}
		/* translators: %s: Slug */
		self::back( $summary, sprintf( __( 'Entfernen von „%s“ gestartet. Der Build dauert einige Minuten; den Stand zeigt diese Seite.', 'nextpress-vibe-coder' ), $slug ) );
	}

	public static function handle_revert(): void {
		$id = isset( $_POST['changeset'] ) ? (int) $_POST['changeset'] : 0; // phpcs:ignore WordPress.Security.NonceVerification
		self::guard( 'npvc_component_revert_' . $id );
		$changeset = NPVC_Changesets::get( $id );
		$result    = $changeset && 'code' === $changeset['kind']
			? NPVC_Changesets::revert( $id, get_current_user_id() )
			: new WP_Error( 'npvc_changeset_state', __( 'Diese Änderung gibt es nicht.', 'nextpress-vibe-coder' ) );
		if ( ! is_wp_error( $result ) && (int) $changeset['conversation_id'] > 0 ) {
			NPVC_Runs::add_message( (int) $changeset['conversation_id'], null, 'system_note', array( array( 'type' => 'changeset_event', 'changesetId' => $id, 'event' => 'revert_started' ) ) );
		}
		/* translators: %d: Nummer der Änderung */
		self::back( $result, sprintf( __( 'Änderung #%d wird zurückgenommen.', 'nextpress-vibe-coder' ), $id ) );
	}

	public static function handle_package_add(): void {
		self::guard( 'npvc_package_add' );
		$name    = isset( $_POST['package'] ) ? sanitize_text_field( wp_unslash( $_POST['package'] ) ) : ''; // phpcs:ignore WordPress.Security.NonceVerification
		$version = isset( $_POST['version'] ) ? sanitize_text_field( wp_unslash( $_POST['version'] ) ) : ''; // phpcs:ignore WordPress.Security.NonceVerification
		$info    = NPVC_Components::approve_package( $name, $version, get_current_user_id() );
		$extra   = is_array( $info ) ? self::package_notes( $info ) : array();
		/* translators: 1: Paket, 2: Version */
		$message = sprintf( __( '%1$s@%2$s ist freigegeben. Komponenten können es ab sofort importieren; installiert wird es beim nächsten Build.', 'nextpress-vibe-coder' ), strtolower( trim( $name ) ), trim( $version ) );
		self::back( $info, $message . ( $extra ? ' (' . implode( ' · ', $extra ) . ')' : '' ) );
	}

	public static function handle_package_remove(): void {
		self::guard( 'npvc_package_remove' );
		$name = isset( $_POST['package'] ) ? sanitize_text_field( wp_unslash( $_POST['package'] ) ) : ''; // phpcs:ignore WordPress.Security.NonceVerification
		/* translators: %s: Paket */
		self::back( NPVC_Components::revoke_package( $name ), sprintf( __( 'Die Freigabe für %s ist entzogen. Beim nächsten Build wird das Paket entfernt.', 'nextpress-vibe-coder' ), $name ) );
	}
}
