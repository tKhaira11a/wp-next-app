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
 * Admin-Seiten: Chat (M2: Platzhalter, die React-App folgt in M3) und Einstellungen.
 */
final class NPVC_Admin {

	public static function init(): void {
		add_action( 'admin_menu', array( __CLASS__, 'menu' ) );
		add_action( 'admin_enqueue_scripts', array( __CLASS__, 'enqueue' ) );
	}

	public static function menu(): void {
		add_menu_page(
			__( 'Vibe-Coder', 'nextpress-vibe-coder' ),
			__( 'Vibe-Coder', 'nextpress-vibe-coder' ),
			NPVC_Roles::CAP_CHAT,
			NPVC_CHAT_PAGE,
			array( __CLASS__, 'render_chat' ),
			'dashicons-format-chat',
			2
		);
		add_submenu_page(
			NPVC_CHAT_PAGE,
			__( 'Chat', 'nextpress-vibe-coder' ),
			__( 'Chat', 'nextpress-vibe-coder' ),
			NPVC_Roles::CAP_CHAT,
			NPVC_CHAT_PAGE,
			array( __CLASS__, 'render_chat' )
		);
		add_submenu_page(
			NPVC_CHAT_PAGE,
			__( 'Vibe-Coder-Einstellungen', 'nextpress-vibe-coder' ),
			__( 'Einstellungen', 'nextpress-vibe-coder' ),
			'manage_options',
			NPVC_SETTINGS_PAGE,
			array( __CLASS__, 'render_settings' )
		);
	}

	public static function enqueue( string $hook ): void {
		if ( str_ends_with( $hook, 'page_' . NPVC_CHAT_PAGE ) && current_user_can( NPVC_Roles::CAP_CHAT ) ) {
			self::enqueue_chat();
			return;
		}
		if ( ! str_ends_with( $hook, '_page_' . NPVC_SETTINGS_PAGE ) || ! current_user_can( 'manage_options' ) ) {
			return;
		}
		wp_enqueue_style( 'npvc-admin', plugins_url( 'assets/admin.css', NPVC_FILE ), array(), NPVC_VERSION );
		wp_enqueue_script( 'npvc-settings', plugins_url( 'assets/settings.js', NPVC_FILE ), array( 'wp-api-fetch', 'wp-i18n' ), NPVC_VERSION, true );
		wp_set_script_translations( 'npvc-settings', 'nextpress-vibe-coder', NPVC_DIR . '/languages' );
	}

	/** Chat-App (React, gebaut mit @wordpress/scripts nach build/). */
	private static function enqueue_chat(): void {
		$asset_file = NPVC_DIR . '/build/index.asset.php';
		if ( ! file_exists( $asset_file ) ) {
			return;
		}
		$asset = require $asset_file;
		wp_enqueue_script( 'npvc-chat', plugins_url( 'build/index.js', NPVC_FILE ), $asset['dependencies'], $asset['version'], true );
		wp_enqueue_style( 'npvc-chat', plugins_url( 'build/style-index.css', NPVC_FILE ), array( 'wp-components' ), $asset['version'] );
		wp_set_script_translations( 'npvc-chat', 'nextpress-vibe-coder', NPVC_DIR . '/languages' );
		$settings = NPVC_Settings::get();
		// Nur, was die Oberfläche braucht: kein Key, kein Provider-Detail.
		wp_add_inline_script(
			'npvc-chat',
			'window.npvcChat = ' . wp_json_encode(
				array(
					'restUrl'    => esc_url_raw( rest_url() ),
					'nonce'      => wp_create_nonce( 'wp_rest' ),
					'configured' => '' !== $settings['model'],
					'components' => current_user_can( NPVC_Roles::CAP_COMPONENTS ),
				)
			) . ';',
			'before'
		);
	}

	public static function render_chat(): void {
		if ( ! current_user_can( NPVC_Roles::CAP_CHAT ) ) {
			wp_die( esc_html__( 'Keine Berechtigung.', 'nextpress-vibe-coder' ), 403 );
		}
		?>
		<div class="wrap npvc-chat">
			<h1><?php esc_html_e( 'Vibe-Coder', 'nextpress-vibe-coder' ); ?></h1>
			<div id="npvc-chat-root">
				<?php if ( ! file_exists( NPVC_DIR . '/build/index.js' ) ) : ?>
					<p><?php esc_html_e( 'Die Chat-Oberfläche wurde nicht gebaut (npm run build im Plugin).', 'nextpress-vibe-coder' ); ?></p>
				<?php endif; ?>
			</div>
		</div>
		<?php
	}

	public static function render_settings(): void {
		if ( ! current_user_can( 'manage_options' ) ) {
			wp_die( esc_html__( 'Keine Berechtigung.', 'nextpress-vibe-coder' ), 403 );
		}
		$settings = NPVC_Settings::get();
		$name     = NPVC_Settings::OPTION;
		?>
		<div class="wrap npvc-settings">
			<h1><?php esc_html_e( 'Vibe-Coder-Einstellungen', 'nextpress-vibe-coder' ); ?></h1>
			<?php self::render_environment_notices(); ?>
			<?php settings_errors( NPVC_Settings::OPTION ); ?>

			<form method="post" action="options.php" class="npvc-settings__form" id="npvc-settings-form">
				<?php settings_fields( NPVC_Settings::GROUP ); ?>
				<table class="form-table" role="presentation">
					<tr>
						<th scope="row"><label for="npvc-provider-type"><?php esc_html_e( 'Provider', 'nextpress-vibe-coder' ); ?></label></th>
						<td>
							<select id="npvc-provider-type" name="<?php echo esc_attr( $name ); ?>[provider_type]">
								<option value="openai-compatible" <?php selected( $settings['provider_type'], 'openai-compatible' ); ?>><?php esc_html_e( 'OpenAI-kompatibel (OpenAI, OpenRouter, Ollama, LM Studio, vLLM)', 'nextpress-vibe-coder' ); ?></option>
								<option value="anthropic" <?php selected( $settings['provider_type'], 'anthropic' ); ?>><?php esc_html_e( 'Anthropic (Claude)', 'nextpress-vibe-coder' ); ?></option>
							</select>
						</td>
					</tr>
					<tr>
						<th scope="row"><label for="npvc-base-url"><?php esc_html_e( 'Basis-URL', 'nextpress-vibe-coder' ); ?></label></th>
						<td>
							<input type="url" class="regular-text code" id="npvc-base-url" name="<?php echo esc_attr( $name ); ?>[base_url]" value="<?php echo esc_attr( $settings['base_url'] ); ?>" placeholder="https://api.openai.com/v1" />
							<p class="description"><?php esc_html_e( 'OpenAI-kompatibel: inklusive /v1. Lokales Ollama: http://host.docker.internal:11434/v1. Anthropic: leer lassen für https://api.anthropic.com.', 'nextpress-vibe-coder' ); ?></p>
						</td>
					</tr>
					<tr>
						<th scope="row"><label for="npvc-model"><?php esc_html_e( 'Modell', 'nextpress-vibe-coder' ); ?></label></th>
						<td>
							<input type="text" class="regular-text code" id="npvc-model" name="<?php echo esc_attr( $name ); ?>[model]" value="<?php echo esc_attr( $settings['model'] ); ?>" placeholder="claude-opus-5-5 / qwen3.5:9b" />
							<p class="description"><?php esc_html_e( 'Das Modell muss Tool-Calling beherrschen.', 'nextpress-vibe-coder' ); ?></p>
						</td>
					</tr>
					<tr>
						<th scope="row"><label for="npvc-vision-model"><?php esc_html_e( 'Vision-Modell (optional)', 'nextpress-vibe-coder' ); ?></label></th>
						<td>
							<input type="text" class="regular-text code" id="npvc-vision-model" name="<?php echo esc_attr( $name ); ?>[vision_model]" value="<?php echo esc_attr( $settings['vision_model'] ); ?>" />
							<p class="description"><?php esc_html_e( 'Leer lassen, wenn das Hauptmodell Bilder versteht (dann bekommt es die Bilder direkt). Nur nötig, wenn das Hauptmodell keine Bilder versteht.', 'nextpress-vibe-coder' ); ?></p>
						</td>
					</tr>
					<tr>
						<th scope="row"><label for="npvc-thinking"><?php esc_html_e( 'Thinking', 'nextpress-vibe-coder' ); ?></label></th>
						<td>
							<select id="npvc-thinking" name="<?php echo esc_attr( $name ); ?>[thinking]">
								<option value="auto" <?php selected( $settings['thinking'], 'auto' ); ?>><?php esc_html_e( 'Standard des Modells', 'nextpress-vibe-coder' ); ?></option>
								<option value="on" <?php selected( $settings['thinking'], 'on' ); ?>><?php esc_html_e( 'An', 'nextpress-vibe-coder' ); ?></option>
								<option value="off" <?php selected( $settings['thinking'], 'off' ); ?>><?php esc_html_e( 'Aus', 'nextpress-vibe-coder' ); ?></option>
							</select>
							<p class="description"><?php esc_html_e( 'Nur für OpenAI-kompatible Provider (z. B. Ollama, OpenAI): Modelle mit Denkmodus überlegen vor der Antwort. „An“ ist meist zuverlässiger, „Aus“ deutlich schneller. Die Überlegungen erscheinen nicht im Chat. Bei Anthropic gilt immer der Standard des Modells.', 'nextpress-vibe-coder' ); ?></p>
						</td>
					</tr>
					<tr>
						<th scope="row"><label for="npvc-api-key"><?php esc_html_e( 'API-Key', 'nextpress-vibe-coder' ); ?></label></th>
						<td>
							<input type="password" class="regular-text code" id="npvc-api-key" name="<?php echo esc_attr( $name ); ?>[api_key]" value="" autocomplete="new-password" />
							<p class="description">
								<?php
								if ( NPVC_Settings::has_api_key() ) {
									$hint = NPVC_Settings::api_key_hint();
									echo esc_html(
										'' !== $hint
											/* translators: %s: last four characters of the API key */
											? sprintf( __( 'Gesetzt (••••%s). Leer lassen, um ihn zu behalten.', 'nextpress-vibe-coder' ), $hint )
											: __( 'Gesetzt. Leer lassen, um ihn zu behalten.', 'nextpress-vibe-coder' )
									);
									?>
									<br /><label><input type="checkbox" name="<?php echo esc_attr( $name ); ?>[api_key_clear]" value="1" /> <?php esc_html_e( 'Gespeicherten Key löschen', 'nextpress-vibe-coder' ); ?></label>
									<?php
								} else {
									esc_html_e( 'Nicht gesetzt. Lokale Provider wie Ollama brauchen meist keinen Key.', 'nextpress-vibe-coder' );
								}
								?>
							</p>
						</td>
					</tr>
				</table>
				<p class="npvc-settings__actions">
					<?php submit_button( __( 'Speichern', 'nextpress-vibe-coder' ), 'primary', 'submit', false ); ?>
					<button type="button" class="button" id="npvc-test-connection"><?php esc_html_e( 'Verbindung testen', 'nextpress-vibe-coder' ); ?></button>
				</p>
			</form>
			<div id="npvc-test-result" class="npvc-settings__result" aria-live="polite"></div>
		</div>
		<?php
	}

	private static function render_environment_notices(): void {
		if ( ! NPVC_Crypto::available() ) {
			printf(
				'<div class="notice notice-error"><p>%s</p></div>',
				esc_html__( 'NEXTPRESS_VIBE_ENC_KEY fehlt in wp-config.php. API-Keys können nicht gespeichert werden. build.sh erzeugt den Schlüssel automatisch.', 'nextpress-vibe-coder' )
			);
		}
		if ( ! NPVC_Agent_Client::configured() ) {
			printf(
				'<div class="notice notice-warning"><p>%s</p></div>',
				esc_html__( 'Der vibe-agent ist nicht konfiguriert (NEXTPRESS_VIBE_AGENT_URL / NEXTPRESS_VIBE_AGENT_SECRET). Der Verbindungstest ist deshalb nicht möglich.', 'nextpress-vibe-coder' )
			);
		}
	}
}
