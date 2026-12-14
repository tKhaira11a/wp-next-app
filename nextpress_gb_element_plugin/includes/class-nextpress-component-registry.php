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
 * relativ zu dem die blockDir-Angaben aufgelöst werden. In M1 gibt es nur die
 * mit dem Plugin ausgelieferte Registry; weitere Quellen (z. B. aus dem
 * Build-Worker) kommen über den Filter 'nextpress_component_registry_sources'.
 */
final class NextPress_Component_Registry {

	/** @var array<string, array> blockName => Komponente */
	private $by_block = array();

	/** @var array<string, array> slug => Komponente */
	private $by_slug = array();

	/** @var NextPress_Component_Registry|null */
	private static $instance = null;

	/**
	 * @param array<int, array{file: string, base: string}> $sources
	 */
	public function __construct( array $sources ) {
		foreach ( $sources as $source ) {
			$this->load_source( $source['file'], $source['base'] );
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
			if ( function_exists( 'apply_filters' ) ) {
				$sources = apply_filters( 'nextpress_component_registry_sources', $sources );
			}
			self::$instance = new self( $sources );
		}
		return self::$instance;
	}

	/** Nur für Tests. */
	public static function reset(): void {
		self::$instance = null;
	}

	private function load_source( string $file, string $base ): void {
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
			if ( isset( $this->by_block[ $component['blockName'] ] ) ) {
				continue; // Erste Quelle gewinnt (ausgelieferte Komponenten haben Vorrang).
			}
			$component['__base']                       = $base;
			$this->by_block[ $component['blockName'] ] = $component;
			$this->by_slug[ $component['slug'] ]       = $component;
		}
	}

	/** @return array<int, array> */
	public function all(): array {
		return array_values( $this->by_slug );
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
