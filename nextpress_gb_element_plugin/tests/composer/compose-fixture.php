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
 * Komponiert eine Fixture ohne WordPress (In-Memory-CPT-Writer, IDs ab 100)
 * und gibt { content, created: [{cpt, id, block, meta}] } als JSON aus.
 * Aufruf: php compose-fixture.php fixtures/ueber-uns.json
 */

define( 'ABSPATH', __DIR__ );
require_once dirname( __DIR__, 2 ) . '/includes/class-nextpress-component-registry.php';
require_once dirname( __DIR__, 2 ) . '/includes/composer/class-nextpress-block-composer.php';

final class Memory_Cpt_Writer implements NextPress_Cpt_Writer {
	public $posts = array();
	private $next = 100;
	public function create( string $cpt_slug, string $title, array $meta ): int {
		$id                 = $this->next++;
		$this->posts[ $id ] = array( 'cpt' => $cpt_slug, 'title' => $title, 'meta' => $meta );
		return $id;
	}
}

$plugin   = dirname( __DIR__, 2 );
$registry = new NextPress_Component_Registry( array( array( 'file' => $plugin . '/generated/registry.json', 'base' => $plugin ) ) );
$writer   = new Memory_Cpt_Writer();
// Ohne WordPress: wp_kses_post annähern (nur einfache Inline-Tags erlaubt).
$composer = new NextPress_Block_Composer(
	$registry,
	$writer,
	array( 'sanitize_html' => static function ( $html ) {
		return strip_tags( $html, '<strong><em><a><br><code>' );
	} )
);

try {
	$content = $composer->compose( json_decode( file_get_contents( $argv[1] ), true ) );
} catch ( NextPress_Composer_Exception $e ) {
	fwrite( STDERR, $e->getMessage() . "\n" );
	exit( 3 );
}

$created = array();
foreach ( $composer->created() as $c ) {
	$created[] = $c + array( 'meta' => $writer->posts[ $c['id'] ]['meta'] );
}
echo json_encode( array( 'content' => $content, 'created' => $created ), JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_PRETTY_PRINT );
