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
 * Liest die von tools/nextpress-gen erzeugte Komponenten-Registry (registry.json).
 *
 * Eine Registry-Quelle ist ein Paar aus registry.json und dem Basisverzeichnis,
 * relativ zu dem die blockDir-Angaben aufgelöst werden. Quellen:
 *  1. die mit dem Plugin ausgelieferte Registry (Vorrang),
 *  2. das aktive Release des vibe-builders im Volume (wp-content/nextpress-generated/current),
 *  3. das vorbereitete Release ("staged"): nur CPTs und GraphQL-Felder, keine Blöcke. So kennt
 *     das GraphQL-Schema neue Felder, bevor Next.js gebaut wird (ADR-4, Schema-Stage).
 * Weitere Quellen über den Filter 'nextpress_component_registry_sources'.
 */
final class NextPress_Component_Registry {

	/** @var array<string, array> blockName => Komponente */
	private $by_block = array();

	/** @var array<string, array> slug => Komponente */
	private $by_slug = array();

	/** @var array<string, array> slug => Komponente, nur CPT (Schema-Stage) */
	private $staged = array();

	/** @var NextPress_Component_Registry|null */
	private static $instance = null;

	/**
	 * @param array<int, array{file: string, base: string}> $sources
	 */
	public function __construct( array $sources ) {
		foreach ( $sources as $source ) {
			$this->load_source( $source['file'], $source['base'], ! empty( $source['staged'] ), ! empty( $source['release'] ) );
		}
	}

	/** Registry des laufenden WordPress (gecacht pro Request). */
	public static function instance(): self {
		if ( null === self::$instance ) {
			$plugin_dir = dirname( __DIR__ );
			$sources    = array(
				array(
					'file' => $plugin_dir . '/generated/registry.json',
					'base' => $plugin_dir,
				),
			);
			$sources = array_merge( $sources, self::release_sources() );
			if ( function_exists( 'apply_filters' ) ) {
				$sources = apply_filters( 'nextpress_component_registry_sources', $sources );
			}
			self::$instance = new self( $sources );
		}
		return self::$instance;
	}

	/** Verzeichnis der Builder-Releases (Volume). */
	public static function generated_dir(): string {
		if ( defined( 'NEXTPRESS_GENERATED_DIR' ) ) {
			return rtrim( (string) NEXTPRESS_GENERATED_DIR, '/' );
		}
		return defined( 'WP_CONTENT_DIR' ) ? WP_CONTENT_DIR . '/nextpress-generated' : '';
	}

	/**
	 * Ziel eines Zeigers (current/staged) als Release-Verzeichnis, nur innerhalb von releases/.
	 */
	public static function release_path( string $pointer ): ?string {
		$root = self::generated_dir();
		// Der Builder schaltet die Zeiger per Symlink um. PHP cached realpath()/is_dir() pro Prozess
		// (realpath_cache_ttl, Standard 120 s); ohne Leeren sähe ein Apache-Worker kurz nach dem
		// Umschalten noch das alte Release (Block fehlt, obwohl der Build fertig ist).
		clearstatcache( true );
		if ( '' === $root || ! is_dir( $root . '/' . $pointer ) ) {
			return null;
		}
		$target   = realpath( $root . '/' . $pointer );
		$releases = realpath( $root . '/releases' );
		if ( ! $target || ! $releases || 0 !== strpos( $target, $releases . '/' ) ) {
			return null;
		}
		return preg_match( '/^[a-z0-9][a-z0-9-]{0,63}$/', basename( $target ) ) ? $target : null;
	}

	/** @return array<int, array{file: string, base: string, release?: bool, staged?: bool}> */
	private static function release_sources(): array {
		$sources = array();
		$current = self::release_path( 'current' );
		if ( $current ) {
			$sources[] = array(
				'file'    => $current . '/registry.json',
				'base'    => $current,
				'release' => true,
			);
		}
		$staged = self::release_path( 'staged' );
		if ( $staged && $staged !== $current ) {
			$sources[] = array(
				'file'   => $staged . '/registry.json',
				'base'   => $staged,
				'staged' => true,
			);
		}
		return $sources;
	}

	/** Nur für Tests. */
	public static function reset(): void {
		self::$instance = null;
	}

	private function load_source( string $file, string $base, bool $staged = false, bool $release = false ): void {
		if ( ! is_readable( $file ) ) {
			return;
		}
		$data = json_decode( (string) file_get_contents( $file ), true );
		if ( ! is_array( $data ) || ( $data['registryVersion'] ?? null ) !== 1 || ! is_array( $data['components'] ?? null ) ) {
			if ( function_exists( 'error_log' ) ) {
				error_log( 'NextPress: ungültige Komponenten-Registry ' . $file );
			}
			return;
		}
		foreach ( $data['components'] as $component ) {
			if ( ! is_array( $component ) || empty( $component['blockName'] ) || empty( $component['slug'] ) ) {
				continue;
			}
			if ( isset( $this->by_block[ $component['blockName'] ] ) ) {
				continue; // Erste Quelle gewinnt (ausgelieferte Komponenten haben Vorrang).
			}
			$component['__base']    = $base;
			$component['__release'] = $release;
			if ( $staged ) {
				$this->staged[ $component['slug'] ] = $component;
				continue;
			}
			unset( $this->staged[ $component['slug'] ] );
			$this->by_block[ $component['blockName'] ] = $component;
			$this->by_slug[ $component['slug'] ]       = $component;
		}
	}

	/** @return array<int, array> */
	public function all(): array {
		return array_values( $this->by_slug );
	}

	/**
	 * Komponenten der Schema-Stage, die noch nicht aktiv sind (nur CPT + GraphQL).
	 *
	 * @return array<int, array>
	 */
	public function staged(): array {
		return array_values( array_diff_key( $this->staged, $this->by_slug ) );
	}

	public function get_by_block( string $block_name ): ?array {
		return $this->by_block[ $block_name ] ?? null;
	}

	public function get_by_slug( string $slug ): ?array {
		return $this->by_slug[ $slug ] ?? null;
	}

	public function block_dir( array $component ): string {
		return rtrim( $component['__base'], '/' ) . '/' . $component['blockDir'];
	}
}
