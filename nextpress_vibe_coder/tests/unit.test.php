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
 * Unit-Tests ohne WordPress (Crypto, Settings-Validierung, Key-Ablage, HMAC-Parität mit dem Agent,
 * Run-Token, Design-Token-Validierung).
 * Aufruf: php tests/unit.test.php  → Exit 0 bei Erfolg.
 * Rollen, Lockdown und REST prüft scripts/test-vibe-coder.sh gegen den laufenden Stack.
 */

define( 'ABSPATH', __DIR__ );
define( 'NEXTPRESS_VIBE_ENC_KEY', base64_encode( str_repeat( 'k', 32 ) ) );

// --- minimale WordPress-Stubs -------------------------------------------------------------
class WP_Error {
	private $code;
	private $message;
	public function __construct( $code = '', $message = '' ) {
		$this->code    = $code;
		$this->message = $message;
	}
	public function get_error_code() {
		return $this->code;
	}
	public function get_error_message() {
		return $this->message;
	}
	public function add_data( $data ) {}
}
function is_wp_error( $thing ) {
	return $thing instanceof WP_Error;
}
function __( $text ) {
	return $text;
}
function add_action() {}
function add_filter() {}
function sanitize_key( $key ) {
	return preg_replace( '/[^a-z0-9_\-]/', '', strtolower( (string) $key ) );
}
function wp_unslash( $value ) {
	return $value;
}
function wp_parse_url( $url ) {
	return parse_url( $url );
}
function esc_url_raw( $url ) {
	return $url;
}
if ( ! function_exists( 'mb_substr' ) ) { // WordPress bringt einen Polyfill mit (compat.php).
	function mb_substr( $text, $start, $length = null ) {
		return implode( '', array_slice( preg_split( '//u', (string) $text, -1, PREG_SPLIT_NO_EMPTY ), $start, $length ) );
	}
}
function untrailingslashit( $value ) {
	return rtrim( (string) $value, '/\\' );
}
function wp_salt( $scheme = 'auth' ) {
	return 'test-salt-' . $scheme;
}
function wp_json_encode( $data ) {
	return json_encode( $data );
}
function sanitize_text_field( $text ) {
	return trim( strip_tags( (string) $text ) );
}
$GLOBALS['npvc_test_options'] = array();
function get_option( $name, $default = false ) {
	return $GLOBALS['npvc_test_options'][ $name ] ?? $default;
}
function update_option( $name, $value ) {
	if ( 'npvc_api_key' === $name ) {
		$value = NPVC_Settings::guard_key_option( $value );
	}
	$GLOBALS['npvc_test_options'][ $name ] = $value;
	return true;
}
function delete_option( $name ) {
	unset( $GLOBALS['npvc_test_options'][ $name ] );
	return true;
}

$plugin = dirname( __DIR__ );
require_once $plugin . '/includes/class-npvc-config.php';
require_once $plugin . '/includes/class-npvc-crypto.php';
require_once $plugin . '/includes/class-npvc-settings.php';
require_once $plugin . '/includes/class-npvc-agent-client.php';
require_once $plugin . '/includes/class-npvc-run-token.php';
require_once $plugin . '/includes/class-npvc-theme-settings.php';

// --- Mini-Runner -------------------------------------------------------------------------
$failures = 0;
function check( string $name, bool $ok, string $info = '' ): void {
	global $failures;
	echo ( $ok ? '✔ ' : '✖ ' ) . $name . ( $ok || '' === $info ? '' : "\n    $info" ) . "\n";
	if ( ! $ok ) {
		$failures++;
	}
}

// Crypto
$secret    = 'sk-ant-test-abcdefghijklmnop';
$encrypted = NPVC_Crypto::encrypt( $secret );
check( 'Crypto: verschlüsselt mit Präfix, ohne Klartext', is_string( $encrypted ) && str_starts_with( $encrypted, 'v1:' ) && false === strpos( $encrypted, $secret ) );
check( 'Crypto: Roundtrip', NPVC_Crypto::decrypt( $encrypted ) === $secret );
check( 'Crypto: zwei Verschlüsselungen unterscheiden sich (Nonce)', NPVC_Crypto::encrypt( $secret ) !== $encrypted );
$raw      = base64_decode( substr( $encrypted, 3 ) );
$raw[30]  = chr( ord( $raw[30] ) ^ 1 );
$tampered = 'v1:' . base64_encode( $raw );
check( 'Crypto: manipulierter Ciphertext wird abgelehnt', is_wp_error( NPVC_Crypto::decrypt( $tampered ) ) );
check( 'Crypto: unbekanntes Format wird abgelehnt', is_wp_error( NPVC_Crypto::decrypt( 'klartext' ) ) );

// Settings-Validierung
$valid = NPVC_Settings::sanitize_fields(
	array( 'provider_type' => 'openai-compatible', 'base_url' => 'http://host.docker.internal:11434/v1', 'model' => 'llama3.1:8b', 'vision_model' => 'llava<script>' )
);
check( 'Settings: lokale Ollama-URL erlaubt', is_array( $valid ) && 'http://host.docker.internal:11434/v1' === $valid['base_url'] );
check( 'Settings: Modellname bereinigt', is_array( $valid ) && 'llama3.1:8b' === $valid['model'] && 'llavascript' === $valid['vision_model'] );
check( 'Settings: unbekannter Provider', is_wp_error( NPVC_Settings::sanitize_fields( array( 'provider_type' => 'gemini', 'model' => 'm' ) ) ) );
check( 'Settings: file:// abgelehnt', is_wp_error( NPVC_Settings::sanitize_fields( array( 'provider_type' => 'openai-compatible', 'base_url' => 'file:///etc/passwd', 'model' => 'm' ) ) ) );
check( 'Settings: Zugangsdaten in URL abgelehnt', is_wp_error( NPVC_Settings::sanitize_fields( array( 'provider_type' => 'openai-compatible', 'base_url' => 'https://u:p@x.example/v1', 'model' => 'm' ) ) ) );
$ollama = NPVC_Settings::sanitize_fields( array( 'provider_type' => 'openai-compatible', 'base_url' => 'http://host.docker.internal:11434/v1', 'model' => 'qwen3.5:9b', 'thinking' => 'off' ) );
check( 'Settings: Thinking aus wird übernommen und an den Agent gegeben', 'off' === $ollama['thinking'] && 'off' === NPVC_Settings::to_agent_config( $ollama, '' )['thinking'] );
$auto = NPVC_Settings::sanitize_fields( array( 'provider_type' => 'openai-compatible', 'base_url' => 'http://h/v1', 'model' => 'm', 'thinking' => 'evil' ) );
check( 'Settings: unbekannter Thinking-Wert → auto, nicht an den Agent', 'auto' === $auto['thinking'] && ! isset( NPVC_Settings::to_agent_config( $auto, '' )['thinking'] ) );
check( 'Settings: OpenAI-kompatibel braucht Basis-URL', is_wp_error( NPVC_Settings::sanitize_fields( array( 'provider_type' => 'openai-compatible', 'model' => 'm' ) ) ) );
$anthropic = NPVC_Settings::sanitize_fields( array( 'provider_type' => 'anthropic', 'model' => 'claude-opus-5-5' ) );
check( 'Settings: Anthropic ohne Basis-URL ok', is_array( $anthropic ) && '' === $anthropic['base_url'] );

// Key-Ablage über das Formular
$clean = NPVC_Settings::sanitize( array( 'provider_type' => 'anthropic', 'model' => 'claude-opus-5-5', 'api_key' => $secret ) );
check( 'Formular: api_key landet nicht im Klartext-Array', ! isset( $clean['api_key'] ) && ! in_array( $secret, $clean, true ) );
check( 'Formular: Key verschlüsselt gespeichert', str_starts_with( (string) get_option( 'npvc_api_key' ), 'v1:' ) );
check( 'Formular: Hinweis = letzte 4 Zeichen', 'mnop' === NPVC_Settings::api_key_hint() );
check( 'Formular: Entschlüsselung liefert Key', NPVC_Settings::api_key() === $secret );
update_option( 'npvc_api_key', 'klartext-key' );
check( 'Guard: Klartext in npvc_api_key wird verworfen', str_starts_with( (string) get_option( 'npvc_api_key' ), 'v1:' ) );
NPVC_Settings::sanitize( array( 'provider_type' => 'anthropic', 'model' => 'claude-opus-5-5', 'api_key' => '' ) );
check( 'Formular: leeres Feld behält Key', NPVC_Settings::api_key() === $secret );
NPVC_Settings::sanitize( array( 'provider_type' => 'anthropic', 'model' => 'claude-opus-5-5', 'api_key_clear' => '1' ) );
check( 'Formular: Key löschen', ! NPVC_Settings::has_api_key() && '' === NPVC_Settings::api_key_hint() );

$config = NPVC_Settings::to_agent_config( $valid, '' );
check( 'Agent-Konfiguration: ohne Key kein apiKey-Feld', ! array_key_exists( 'apiKey', $config ) && 'llavascript' === $config['visionModel'] );

// HMAC-Parität mit services/vibe-agent/test/hmac-logger.test.ts
$canonical = NPVC_Agent_Client::canonical( '1800000000', 'nonce_vector_0123456789', 'post', '/v1/provider/test', '{"provider":{"type":"anthropic"}}' );
check(
	'HMAC: gleicher Testvektor wie im Agent',
	'5abf0a70ade2309b8174ccde1c083f60689368c5862b6607b3e97a8d3a3cded3' === NPVC_Agent_Client::sign( 'vector-secret-0123456789abcdef0123456789', $canonical )
);

// Run-Token: signiert, ablaufend, nicht fälschbar
$issued = NPVC_Run_Token::issue( 7, 42, 3 );
$parsed = NPVC_Run_Token::parse( $issued['token'] );
check( 'Run-Token: Roundtrip', is_array( $parsed ) && 7 === (int) $parsed['uid'] && 42 === (int) $parsed['run'] && $issued['jti'] === $parsed['jti'] );
list( $payload, $sig ) = explode( '.', $issued['token'] );
$forged = rtrim( strtr( base64_encode( json_encode( array( 'uid' => 1, 'run' => 42, 'conv' => 3, 'exp' => time() + 60, 'jti' => $issued['jti'] ) ) ), '+/', '-_' ), '=' );
check( 'Run-Token: geänderte Nutzlast abgelehnt', null === NPVC_Run_Token::parse( $forged . '.' . $sig ) );
check( 'Run-Token: Müll abgelehnt', null === NPVC_Run_Token::parse( 'abc' ) && null === NPVC_Run_Token::parse( '' ) );
$expired = NPVC_Run_Token::issue( 7, 42, 3, -10 );
check( 'Run-Token: abgelaufen abgelehnt', null === NPVC_Run_Token::parse( $expired['token'] ) );
check( 'Run-Token: Ability-Routen erlaubt', NPVC_Run_Token::route_allowed( '/wp-abilities/v1/abilities' ) && NPVC_Run_Token::route_allowed( '/wp-abilities/v1/abilities/nextpress-vibe/content-create/run' ) && NPVC_Run_Token::route_allowed( '/nextpress-vibe/v1/internal/runs/42/finish' ) );
check( 'Run-Token: fremde Routen gesperrt', ! NPVC_Run_Token::route_allowed( '/wp/v2/users' ) && ! NPVC_Run_Token::route_allowed( '/wp-abilities/v1/abilities/core/get-site-info/run' ) && ! NPVC_Run_Token::route_allowed( '/nextpress-vibe/v1/changesets/1/apply' ) );

// Design-Tokens
$theme = NPVC_Theme_Settings::validate( array( 'palette' => array( array( 'slug' => 'brand', 'name' => 'Marke', 'color' => '#ff6600' ) ), 'fontSizes' => array( array( 'slug' => 'xl', 'name' => 'XL', 'size' => 'clamp(1.5rem, 2vw + 1rem, 3rem)' ) ) ) );
check( 'Theme: gültige Tokens', is_array( $theme ) && '#ff6600' === $theme['palette'][0]['color'] );
check( 'Theme: CSS-Injektion in Farbe abgelehnt', is_wp_error( NPVC_Theme_Settings::validate( array( 'palette' => array( array( 'slug' => 'x', 'color' => 'red;}body{display:none' ) ) ) ) ) );
check( 'Theme: ungültiger Slug abgelehnt', is_wp_error( NPVC_Theme_Settings::validate( array( 'palette' => array( array( 'slug' => '../x', 'color' => '#fff' ) ) ) ) ) );
check( 'Theme: url() in Größe abgelehnt', is_wp_error( NPVC_Theme_Settings::validate( array( 'fontSizes' => array( array( 'slug' => 'x', 'size' => 'url(evil)' ) ) ) ) ) );

// Seiten-Editor: eindeutige Verwechslungen kleinerer Modelle werden vor dem Composer korrigiert
require_once $plugin . '/includes/class-npvc-page-editor.php';
$registry = new class() {
	public function get_by_block( string $name ) {
		$map = array(
			'nextpress-block/timeline-container' => array( 'children' => array( 'block' => 'nextpress-block/timeline-item' ), 'innerContent' => null, 'fields' => array() ),
			'nextpress-block/timeline-item'      => array( 'children' => null, 'innerContent' => array( 'allowed' => array( 'core/paragraph' ) ), 'fields' => array( array( 'key' => 'item_title' ) ) ),
			'nextpress-block/hero'               => array( 'children' => null, 'innerContent' => null, 'fields' => array( array( 'key' => 'image' ), array( 'key' => 'image_alt' ) ) ),
		);
		return $map[ $name ] ?? null;
	}
	public function all(): array {
		return array( array( 'blockName' => 'nextpress-block/hero' ), array( 'blockName' => 'nextpress-block/timeline-container' ) );
	}
};
$editor = ( new ReflectionClass( 'NPVC_Page_Editor' ) )->newInstanceWithoutConstructor();
$prop   = new ReflectionProperty( 'NPVC_Page_Editor', 'registry' );
$prop->setAccessible( true );
$prop->setValue( $editor, $registry );
$normalize = new ReflectionMethod( 'NPVC_Page_Editor', 'normalize' );
$normalize->setAccessible( true );
$fixed = $normalize->invoke( $editor, array( 'block' => 'nextpress-block/timeline-container', 'innerBlocks' => array( array( 'block' => 'nextpress-block/timeline-item', 'children' => array( array( 'block' => 'core/paragraph', 'content' => 'x' ) ) ) ) ) );
check( 'Editor: innerBlocks → children bei Kind-Komponenten', isset( $fixed['children'][0] ) && ! isset( $fixed['innerBlocks'] ) );
check( 'Editor: children → innerBlocks bei freiem Inhalt (verschachtelt)', isset( $fixed['children'][0]['innerBlocks'][0] ) && ! isset( $fixed['children'][0]['children'] ) );
$mixed = array( 'block' => 'nextpress-block/timeline-container', 'innerBlocks' => array( array( 'block' => 'core/paragraph' ) ) );
check( 'Editor: uneindeutige Fälle bleiben für die Composer-Prüfung', $mixed === $normalize->invoke( $editor, $mixed ) );
$hero = $normalize->invoke( $editor, array( 'block' => 'nextpress-block/hero', 'fields' => array( 'image' => array( 'url' => 'https://example.org/a.png', 'alt' => 'Team' ) ) ) );
$para = $normalize->invoke( $editor, array( 'block' => 'core/paragraph', 'content' => '<p>Wir freuen uns auf Ihre <b>Nachricht</b>.</p>' ) );
check( 'Editor: umschließendes <p> im Absatz wird entfernt', 'Wir freuen uns auf Ihre <b>Nachricht</b>.' === $para['content'] );
check( 'Editor: Bild als Objekt → URL + alt', 'https://example.org/a.png' === $hero['fields']['image'] && 'Team' === $hero['fields']['image_alt'] );

if ( ! class_exists( 'NextPress_Composer_Exception' ) ) {
	// Wie im Block-Plugin (nextpress_gb_element_plugin/includes/composer), hier ohne dessen Abhängigkeiten.
	class NextPress_Composer_Exception extends Exception {
		private string $path;
		public function __construct( string $path, string $message ) {
			$this->path = $path;
			parent::__construct( "$path: $message" );
		}
		public function get_path(): string {
			return $this->path;
		}
	}
}
$invalid = new ReflectionMethod( 'NPVC_Page_Editor', 'invalid' );
$invalid->setAccessible( true );
$unknown = $invalid->invoke( $editor, new NextPress_Composer_Exception( 'blocks[1]', 'Unbekannter Block "nextpress-block/timeline"' ) );
check( 'Editor: unbekannter Block nennt gültige Blöcke', str_contains( $unknown->get_error_message(), 'nextpress-block/timeline-container' ) );

// --- Builder-HMAC (vibe-builder → WP) -------------------------------------------------------
define( 'NEXTPRESS_VIBE_BUILDER_SECRET', str_repeat( 'b', 64 ) );
if ( ! function_exists( 'add_option' ) ) {
	function add_option( $name, $value ) {
		if ( array_key_exists( $name, $GLOBALS['npvc_test_options'] ) ) {
			return false;
		}
		$GLOBALS['npvc_test_options'][ $name ] = $value;
		return true;
	}
}
function wp_rand( $min = 0, $max = 0 ) {
	return 2;
}
class WP_REST_Request {
	public function __construct( private string $method, private string $route, private string $body, private array $headers ) {}
	public function get_method() {
		return $this->method;
	}
	public function get_route() {
		return $this->route;
	}
	public function get_body() {
		return $this->body;
	}
	public function get_header( $name ) {
		return $this->headers[ $name ] ?? null;
	}
}
require_once $plugin . '/includes/class-npvc-builder-client.php';
$route   = '/nextpress-vibe/v1/internal/builder/claim';
$signed  = static function ( string $body, ?int $ts = null, ?string $nonce = null, string $route = '/nextpress-vibe/v1/internal/builder/claim', ?string $secret = null ) {
	$ts    = (string) ( $ts ?? time() );
	$nonce = $nonce ?? bin2hex( random_bytes( 16 ) );
	$sig   = NPVC_Agent_Client::sign( $secret ?? NEXTPRESS_VIBE_BUILDER_SECRET, NPVC_Agent_Client::canonical( $ts, $nonce, 'POST', $route, $body ) );
	return array( 'x_npvc_timestamp' => $ts, 'x_npvc_nonce' => $nonce, 'x_npvc_signature' => $sig );
};
$headers = $signed( '{"builder":"vibe-builder"}' );
check( 'Builder-HMAC: gültige Signatur', NPVC_Builder_Client::verify( new WP_REST_Request( 'POST', $route, '{"builder":"vibe-builder"}', $headers ) ) );
check( 'Builder-HMAC: Nonce nur einmal', ! NPVC_Builder_Client::verify( new WP_REST_Request( 'POST', $route, '{"builder":"vibe-builder"}', $headers ) ) );
check( 'Builder-HMAC: anderer Body abgelehnt', ! NPVC_Builder_Client::verify( new WP_REST_Request( 'POST', $route, '{"builder":"x"}', $signed( '{"builder":"vibe-builder"}' ) ) ) );
check( 'Builder-HMAC: andere Route abgelehnt', ! NPVC_Builder_Client::verify( new WP_REST_Request( 'POST', '/nextpress-vibe/v1/internal/builder/jobs/1/finish', '{}', $signed( '{}' ) ) ) );
check( 'Builder-HMAC: alter Zeitstempel abgelehnt', ! NPVC_Builder_Client::verify( new WP_REST_Request( 'POST', $route, '{}', $signed( '{}', time() - 600 ) ) ) );
check( 'Builder-HMAC: Agent-Secret gilt nicht', ! NPVC_Builder_Client::verify( new WP_REST_Request( 'POST', $route, '{}', $signed( '{}', null, null, $route, str_repeat( 'a', 64 ) ) ) ) );

// --- Komponenten: ZIP und Analyse-Kurzfassung ----------------------------------------------
class NPVC_Roles {
	const CAP_COMPONENTS = 'nextpress_vibe_components';
}
function sanitize_file_name( $name ) {
	return preg_replace( '/[^A-Za-z0-9._-]/', '', (string) $name );
}
function wp_basename( $path ) {
	return basename( (string) $path );
}
require_once $plugin . '/includes/class-npvc-components.php';
if ( class_exists( 'ZipArchive' ) ) {
	$zip_path = tempnam( sys_get_temp_dir(), 'npvc' );
	$zip      = new ZipArchive();
	$zip->open( $zip_path, ZipArchive::OVERWRITE );
	$zip->addFromString( 'price-card/PriceCard.tsx', 'export default function PriceCard() { return null; }' );
	$zip->addFromString( '__MACOSX/price-card/._PriceCard.tsx', 'junk' );
	$zip->addEmptyDir( 'price-card/lib' );
	$zip->close();
	$unzip = new ReflectionMethod( 'NPVC_Components', 'unzip' );
	$files = $unzip->invoke( null, $zip_path );
	check( 'ZIP: Dateien gelesen, Mac-Reste und Ordner übersprungen', is_array( $files ) && 1 === count( $files ) && 'price-card/PriceCard.tsx' === $files[0]['path'], wp_json_encode( $files ) );

	$zip->open( $zip_path, ZipArchive::OVERWRITE );
	$zip->addFromString( 'x/node_modules/react/index.js', '1' );
	$zip->close();
	$nm = $unzip->invoke( null, $zip_path );
	check( 'ZIP: node_modules abgelehnt', is_wp_error( $nm ) );

	$zip->open( $zip_path, ZipArchive::OVERWRITE );
	$zip->addFromString( 'big.tsx', str_repeat( 'a', NPVC_Components::MAX_BYTES + 1 ) );
	$zip->close();
	$big = $unzip->invoke( null, $zip_path );
	check( 'ZIP: zu große Inhalte vor dem Entpacken abgelehnt', is_wp_error( $big ) && 'npvc_source_size' === $big->get_error_code() );
	unlink( $zip_path );
} else {
	echo "- ZIP-Tests übersprungen (PHP ohne zip-Erweiterung)\n";
}
$brief = NPVC_Components::analysis_brief(
	array(
		'files'    => array( array( 'path' => 'PriceCard.tsx', 'bytes' => 10 ) ),
		'ignored'  => array( 'package.json' ),
		'analysis' => array(
			'ok'         => false,
			'violations' => array( array( 'file' => 'PriceCard.tsx', 'line' => 3, 'rule' => 'import', 'message' => 'Paket "axios" ist nicht freigegeben.' ) ),
			'entry'      => array( 'name' => 'PriceCard', 'file' => 'PriceCard.tsx', 'props' => array( array( 'name' => 'title', 'type' => 'string', 'optional' => false, 'field' => array( 'type' => 'string' ) ) ) ),
			'candidates' => array(),
			'notes'      => array(),
		),
	)
);
check( 'Analyse-Kurzfassung', 'PriceCard (PriceCard.tsx)' === $brief['component'] && 'PriceCard.tsx:3: Paket "axios" ist nicht freigegeben.' === $brief['problems'][0] && 'string' === $brief['props'][0]['field'], wp_json_encode( $brief ) );

// --- M5: Freigabe von npm-Paketen (Formatprüfung vor jeder Anfrage an den Builder) ------------
foreach ( array( array( 'Date Fns', '1.0.0', 'npvc_package_name' ), array( '../evil', '1.0.0', 'npvc_package_name' ), array( 'git+https://x.y/z', '1.0.0', 'npvc_package_name' ), array( 'date-fns', '^4.1.0', 'npvc_package_version' ), array( 'date-fns', 'latest', 'npvc_package_version' ), array( 'date-fns', '4.1', 'npvc_package_version' ) ) as $case ) {
	$result = NPVC_Components::approve_package( $case[0], $case[1], 1 );
	check( "Paket-Freigabe abgelehnt: {$case[0]}@{$case[1]}", is_wp_error( $result ) && $case[2] === $result->get_error_code() );
}
update_option( NPVC_Components::PACKAGES_OPTION, array( array( 'name' => 'date-fns', 'version' => '4.1.0', 'approvedBy' => 1 ), 'kaputt', array( 'name' => 'ohne-version' ) ) );
check( 'Freigegebene Pakete: ungültige Einträge ignoriert', array( array( 'name' => 'date-fns', 'version' => '4.1.0' ) ) === NPVC_Components::packages_for_builder() );
delete_option( NPVC_Components::PACKAGES_OPTION );
check( 'Freigegebene Pakete: leer ohne Option', array() === NPVC_Components::packages_for_builder() );

// --- Eigener Gutenberg-Code (manifest.block): nur Upload, nur unfiltered_html -------------------
$GLOBALS['npvc_test_caps'] = array( 7 => array( 'unfiltered_html' => true ), 8 => array() );
if ( ! function_exists( 'user_can' ) ) {
	function user_can( $user, $cap ) {
		return ! empty( $GLOBALS['npvc_test_caps'][ (int) $user ][ $cap ] );
	}
}
$block_manifest = array( 'slug' => 'zitat-karte', 'block' => array( 'root' => 'editor', 'dir' => 'editor' ) );
check( 'Eigener Block: Paket + Admin + Upload erlaubt', true === NPVC_Components::check_custom_block( $block_manifest, array( 'kind' => 'upload' ), 7, true ) );
$no_package = NPVC_Components::check_custom_block( $block_manifest, array( 'kind' => 'upload' ), 7 );
check( 'Eigener Block: ohne Paket (AI-Manifest) abgelehnt', is_wp_error( $no_package ) && 'npvc_custom_block_package' === $no_package->get_error_code() );
$denied = NPVC_Components::check_custom_block( $block_manifest, array( 'kind' => 'upload' ), 8, true );
check( 'Eigener Block: ohne unfiltered_html abgelehnt', is_wp_error( $denied ) && 'npvc_custom_block_forbidden' === $denied->get_error_code() );
$ai = NPVC_Components::check_custom_block( $block_manifest, array( 'kind' => 'ai' ), 7, true );
check( 'Eigener Block: von der AI geschriebener Code abgelehnt', is_wp_error( $ai ) && 'npvc_custom_block_source' === $ai->get_error_code() );
check( 'Eigener Block: fehlende Quelle abgelehnt', is_wp_error( NPVC_Components::check_custom_block( $block_manifest, null, 7, true ) ) );
check( 'Ohne block: keine Einschränkung', true === NPVC_Components::check_custom_block( array( 'slug' => 'hero-x' ), array( 'kind' => 'ai' ), 8 ) );
check( 'Paket erkannt (component.manifest.json)', NPVC_Components::is_package( array( array( 'path' => 'x/component.manifest.json', 'data' => '{}' ) ) ) && ! NPVC_Components::is_package( array( array( 'path' => 'x/Karte.tsx', 'data' => '' ) ) ) );
check( 'Paket-Prüfung auch bei block.json ohne Manifest', NPVC_Components::needs_package_check( array( array( 'path' => 'G/block.json', 'data' => '{}' ) ) ) );
check( 'Keine Paket-Prüfung für einzelne .tsx (AI-Analyse)', ! NPVC_Components::needs_package_check( array( array( 'path' => 'Karte.tsx', 'data' => '' ) ) ) );
check( 'Problemzeile: Datei, Zeile, Regel', 'a/src/x.js:3 [editor-network] fetch' === NPVC_Components::problem_line( array( 'file' => 'a/src/x.js', 'line' => 3, 'rule' => 'editor-network', 'message' => 'fetch' ) ) );

echo $failures ? "\n$failures Fehler\n" : "\nAlle Tests bestanden\n";
exit( $failures ? 1 : 0 );
