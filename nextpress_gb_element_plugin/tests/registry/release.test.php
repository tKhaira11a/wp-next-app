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
 * Registry-Quellen aus dem Builder-Volume: current (aktiv), staged (nur CPT), Pfad-Prüfung.
 * Aufruf: php tests/registry/release.test.php
 */

define( 'ABSPATH', __DIR__ );
$root = sys_get_temp_dir() . '/np-registry-' . getmypid();
define( 'NEXTPRESS_GENERATED_DIR', $root );
require_once dirname( __DIR__, 2 ) . '/includes/class-nextpress-component-registry.php';

$failures = 0;
$check    = static function ( string $name, bool $ok ) use ( &$failures ) {
	echo ( $ok ? '✔ ' : '✘ ' ) . $name . "\n";
	$failures += $ok ? 0 : 1;
};
$component = static fn( string $slug ) => array(
	'slug'      => $slug,
	'blockName' => 'nextpress-block/' . $slug,
	'blockDir'  => 'blocks/' . $slug,
	'cpt'       => array( 'slug' => str_replace( '-', '_', $slug ) ),
);
$release = static function ( string $id, array $slugs ) use ( $root, $component ) {
	mkdir( "$root/releases/$id", 0777, true );
	file_put_contents(
		"$root/releases/$id/registry.json",
		json_encode( array( 'registryVersion' => 1, 'components' => array_map( $component, $slugs ) ) )
	);
};

$release( 'r1', array( 'pricing' ) );
$release( 'r2', array( 'pricing', 'faq' ) );
symlink( 'releases/r1', "$root/current" );
symlink( 'releases/r2', "$root/staged" );

NextPress_Component_Registry::reset();
$registry = NextPress_Component_Registry::instance();
$check( 'aktive Komponente aus current', null !== $registry->get_by_block( 'nextpress-block/pricing' ) );
$check( 'Block-Verzeichnis im Release', str_ends_with( $registry->block_dir( $registry->get_by_slug( 'pricing' ) ), '/releases/r1/blocks/pricing' ) );
$check( 'Release-Komponente markiert', true === $registry->get_by_slug( 'pricing' )['__release'] );
$check( 'staged ist kein Block', null === $registry->get_by_block( 'nextpress-block/faq' ) );
$check( 'staged liefert nur neue CPTs', array( 'faq' ) === array_column( $registry->staged(), 'slug' ) );
$check( 'ausgelieferte Komponenten haben Vorrang', false === ( $registry->get_by_slug( 'hero' )['__release'] ?? true ) );

// Zeiger außerhalb von releases/ wird ignoriert.
unlink( "$root/current" );
mkdir( "$root/evil" );
file_put_contents( "$root/evil/registry.json", json_encode( array( 'registryVersion' => 1, 'components' => array( $component( 'evil' ) ) ) ) );
symlink( 'evil', "$root/current" );
$check( 'Zeiger außerhalb releases/ abgelehnt', null === NextPress_Component_Registry::release_path( 'current' ) );
NextPress_Component_Registry::reset();
$check( 'keine Komponente aus fremdem Pfad', null === NextPress_Component_Registry::instance()->get_by_slug( 'evil' ) );

exec( 'rm -rf ' . escapeshellarg( $root ) );
echo $failures ? "$failures Fehler\n" : "Alle Registry-Tests bestanden\n";
exit( $failures ? 1 : 0 );
