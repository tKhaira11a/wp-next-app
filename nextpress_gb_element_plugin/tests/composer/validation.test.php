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
 * Validierungstests des Block-Composers (ohne WordPress).
 * Aufruf: php tests/composer/validation.test.php  → Exit 0 bei Erfolg.
 */

define( 'ABSPATH', __DIR__ );
require_once dirname( __DIR__, 2 ) . '/includes/class-nextpress-component-registry.php';
require_once dirname( __DIR__, 2 ) . '/includes/composer/class-nextpress-block-composer.php';

final class Counting_Writer implements NextPress_Cpt_Writer {
	public $count = 0;
	public function create( string $cpt_slug, string $title, array $meta ): int {
		return 100 + $this->count++;
	}
}

$plugin   = dirname( __DIR__, 2 );
$registry = new NextPress_Component_Registry( array( array( 'file' => $plugin . '/generated/registry.json', 'base' => $plugin ) ) );

$failures = 0;
$case     = static function ( string $name, array $nodes, ?string $expected_error ) use ( $registry, &$failures ) {
	$writer   = new Counting_Writer();
	$composer = new NextPress_Block_Composer( $registry, $writer );
	try {
		$composer->compose( $nodes );
		$error = null;
	} catch ( NextPress_Composer_Exception $e ) {
		$error = $e->getMessage();
	}
	$ok = null === $expected_error ? null === $error : ( null !== $error && false !== strpos( $error, $expected_error ) );
	if ( null !== $expected_error && $writer->count > 0 ) {
		$ok    = false;
		$error = "Bei ungültiger Eingabe wurden {$writer->count} CPTs geschrieben ($error)";
	}
	echo ( $ok ? '✔ ' : '✖ ' ) . $name . ( $ok ? '' : "\n    erwartet: " . var_export( $expected_error, true ) . "\n    erhalten: " . var_export( $error, true ) ) . "\n";
	if ( ! $ok ) {
		$failures++;
	}
};

$case( 'gültiger Hero', array( array( 'block' => 'nextpress-block/hero', 'fields' => array( 'headline' => 'Hallo' ) ) ), null );
$case( 'unbekannter Block', array( array( 'block' => 'nextpress-block/gibtsnicht' ) ), 'Unbekannter Block' );
$case( 'beliebiger Core-Block nicht erlaubt', array( array( 'block' => 'core/html', 'content' => '<script>' ) ), 'Unbekannter Block' );
$case( 'Pflichtfeld fehlt', array( array( 'block' => 'nextpress-block/hero', 'fields' => array() ) ), 'blocks[0].fields.headline: Pflichtfeld' );
$case( 'unbekanntes Feld', array( array( 'block' => 'nextpress-block/hero', 'fields' => array( 'headline' => 'x', 'foo' => 1 ) ) ), 'unbekanntes Feld' );
$case( 'enum geprüft', array( array( 'block' => 'nextpress-block/hero', 'fields' => array( 'headline' => 'x', 'align' => 'right' ) ) ), 'erlaubt: left, center' );
$case( 'Zahl geprüft', array( array( 'block' => 'nextpress-block/progress', 'fields' => array( 'value' => 'viel' ) ) ), 'Zahl erwartet' );
$case( 'Zahlbereich geprüft', array( array( 'block' => 'nextpress-block/progress', 'fields' => array( 'value' => 120 ) ) ), 'höchstens 100' );
$case( 'javascript:-URL abgelehnt', array( array( 'block' => 'nextpress-block/hero', 'fields' => array( 'headline' => 'x', 'cta_url' => 'javascript:alert(1)' ) ) ), 'ungültige URL' );
$case( 'Kind ohne Eltern', array( array( 'block' => 'nextpress-block/carousel-slide' ) ), 'nur innerhalb' );
$case( 'falsches Kind', array( array( 'block' => 'nextpress-block/carousel', 'children' => array( array( 'block' => 'nextpress-block/hero', 'fields' => array( 'headline' => 'x' ) ) ) ) ), 'erwartet "nextpress-block/carousel-slide"' );
$case( 'min. Kinder', array( array( 'block' => 'nextpress-block/carousel', 'children' => array() ) ), 'mindestens 1' );
$case( 'innerBlocks ohne innerContent', array( array( 'block' => 'nextpress-block/hero', 'fields' => array( 'headline' => 'x' ), 'innerBlocks' => array( array( 'block' => 'core/paragraph', 'content' => 'x' ) ) ) ), 'keinen freien Inhalt' );
$case( 'Fehler tief im Baum → nichts geschrieben', array(
	array( 'block' => 'nextpress-block/hero', 'fields' => array( 'headline' => 'ok' ) ),
	array( 'block' => 'nextpress-block/timeline-container', 'children' => array(
		array( 'block' => 'nextpress-block/timeline-item', 'innerBlocks' => array( array( 'block' => 'core/heading', 'content' => 'x', 'level' => 9 ) ) ),
	) ),
), 'blocks[1].children[0].innerBlocks[0].level' );
$case( 'className nur sichere Zeichen', array( array( 'block' => 'nextpress-block/progress', 'className' => 'a" onclick="x' ) ), 'className' );

// Serialisierung der Attribute wie Gutenberg
$serialized = NextPress_Block_Composer::serialize_attributes( array( 'a' => '<b>--&"' ) );
$expected   = '{"a":"\u003cb\u003e\u002d\u002d\u0026\u0022"}';
if ( $serialized !== $expected ) {
	echo "✖ serialize_attributes: $serialized\n";
	$failures++;
} else {
	echo "✔ serialize_attributes escapt wie Gutenberg\n";
}

exit( $failures ? 1 : 0 );
