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
 * Bearbeitet den Block-Inhalt einer Seite über den Block-Composer (nextpress_gb_element_plugin).
 *
 * Adressierung: Pfade aus Indizes, "2" = dritter Block der obersten Ebene, "2.0" = dessen erstes
 * Kind (Kind-Blöcke bzw. freier Inhalt). Leere Freiform-Blöcke (Leerraum) zählen nicht mit.
 *
 * Copy-on-write: Ein geänderter Block wird samt seinem ganzen Teilbaum (ab der obersten Ebene)
 * neu komponiert, also mit neuen Block-CPTs im Status "draft". Die bisherigen CPTs bleiben
 * unverändert; unveränderte Blöcke behalten ihr Markup und ihre CPT-IDs.
 */
final class NPVC_Page_Editor {

	/** @var NextPress_Component_Registry */
	private $registry;

	/** @var array<int, array> Oberste Ebene (geparste Blöcke ohne Leerraum). */
	private $blocks;

	/** @var array<int, array{cpt:string,id:int,block:string}> */
	private $created = array();

	/** @var int Changeset, dem neue Block-CPTs zugeordnet werden. */
	private $changeset_id;

	public static function available(): bool {
		return class_exists( 'NextPress_Block_Composer' ) && class_exists( 'NextPress_Component_Registry' );
	}

	public function __construct( string $content, int $changeset_id, ?NextPress_Component_Registry $registry = null ) {
		$this->registry     = $registry ?? NextPress_Component_Registry::instance();
		$this->blocks       = self::real_blocks( parse_blocks( $content ) );
		$this->changeset_id = $changeset_id;
	}

	private static function real_blocks( array $blocks ): array {
		$out = array();
		foreach ( $blocks as $block ) {
			if ( null === $block['blockName'] && '' === trim( (string) $block['innerHTML'] ) ) {
				continue;
			}
			$block['innerBlocks'] = self::real_blocks( $block['innerBlocks'] ?? array() );
			$out[]                = $block;
		}
		return $out;
	}

	public function content(): string {
		$parts = array();
		foreach ( $this->blocks as $block ) {
			$parts[] = isset( $block['__markup'] ) ? $block['__markup'] : serialize_block( $block );
		}
		return implode( "\n\n", $parts );
	}

	/** @return array<int, array{cpt:string,id:int,block:string}> */
	public function created(): array {
		return $this->created;
	}

	/* ------------------------------------------------------------------ */
	/* Lesen                                                               */
	/* ------------------------------------------------------------------ */

	/** Block-Baum für die AI: Pfad, Name, Felder, Kinder (ohne Markup). */
	public function structure(): array {
		$out = array();
		foreach ( $this->blocks as $i => $block ) {
			$out[] = $this->describe( $block, (string) $i );
		}
		return $out;
	}

	private function describe( array $block, string $path ): array {
		$name = $block['blockName'] ?? 'core/freeform';
		$item = array(
			'path'  => $path,
			'block' => $name,
		);
		$component = $name ? $this->registry->get_by_block( $name ) : null;
		if ( $component ) {
			$item['component'] = $component['displayName'];
			$node              = $this->decompose_manifest( $block, $component, false );
			$item['fields']    = (object) $node['fields'];
			if ( isset( $node['className'] ) ) {
				$item['className'] = $node['className'];
			}
		} else {
			$text = trim( wp_strip_all_tags( (string) $block['innerHTML'] ) );
			if ( '' !== $text ) {
				$item['text'] = mb_substr( $text, 0, 300 );
			}
			if ( 'core/image' === $name ) {
				$image = self::image_from_html( (string) $block['innerHTML'] );
				$item['url'] = $image['url'];
				$item['alt'] = $image['alt'];
			}
			$item['editable'] = self::core_editable( $block );
		}
		if ( ! empty( $block['innerBlocks'] ) ) {
			$item['children'] = array();
			foreach ( $block['innerBlocks'] as $j => $child ) {
				$item['children'][] = $this->describe( $child, $path . '.' . $j );
			}
		}
		return $item;
	}

	/* ------------------------------------------------------------------ */
	/* Ändern                                                              */
	/* ------------------------------------------------------------------ */

	/**
	 * Fügt neue Knoten ein: ohne $parent auf oberster Ebene, sonst als Kinder des Blocks unter $parent.
	 *
	 * @param array       $nodes    Composer-Knoten.
	 * @param int|null    $position Einfügeposition (null = am Ende).
	 * @param string|null $parent   Pfad des Eltern-Blocks.
	 * @return true|WP_Error
	 */
	public function insert( array $nodes, ?int $position = null, ?string $parent = null ) {
		if ( ! $nodes ) {
			return new WP_Error( 'npvc_empty', 'Keine Blöcke angegeben.', array( 'status' => 400 ) );
		}
		if ( null === $parent || '' === $parent ) {
			$count    = count( $this->blocks );
			$position = null === $position ? $count : max( 0, min( $position, $count ) );
			$composed = $this->compose( array_values( $nodes ) );
			if ( is_wp_error( $composed ) ) {
				return $composed;
			}
			$new = array();
			foreach ( $composed as $markup ) {
				$new[] = self::markup_block( $markup );
			}
			array_splice( $this->blocks, $position, 0, $new );
			return true;
		}
		return $this->edit_tree(
			$parent,
			static function ( array $node ) use ( $nodes, $position ) {
				$key  = isset( $node['children'] ) || ! isset( $node['innerBlocks'] ) ? 'children' : 'innerBlocks';
				$list = $node[ $key ] ?? array();
				$pos  = null === $position ? count( $list ) : max( 0, min( $position, count( $list ) ) );
				array_splice( $list, $pos, 0, array_values( $nodes ) );
				$node[ $key ] = $list;
				return $node;
			},
			true
		);
	}

	/**
	 * Ändert Felder/Klassen/CSS eines Blocks (Werte werden zusammengeführt) oder ersetzt ihn ganz.
	 *
	 * @param array $changes fields (Objekt, wird gemischt), className, css, children (ersetzt), innerBlocks (ersetzt),
	 *                       content/level/url/alt/id (Core-Blöcke), replace (ganzer neuer Knoten)
	 * @return true|WP_Error
	 */
	public function update( string $path, array $changes ) {
		return $this->edit_tree(
			$path,
			static function ( array $node ) use ( $changes ) {
				if ( isset( $changes['replace'] ) && is_array( $changes['replace'] ) ) {
					return $changes['replace'];
				}
				if ( isset( $changes['fields'] ) && is_array( $changes['fields'] ) ) {
					$node['fields'] = array_merge( $node['fields'] ?? array(), $changes['fields'] );
				}
				foreach ( array( 'className', 'css', 'children', 'innerBlocks', 'content', 'level', 'url', 'alt', 'id' ) as $key ) {
					if ( array_key_exists( $key, $changes ) ) {
						$node[ $key ] = $changes[ $key ];
					}
				}
				return $node;
			},
			false
		);
	}

	/** @return true|WP_Error */
	public function remove( string $path ) {
		$indices = self::parse_path( $path );
		if ( is_wp_error( $indices ) ) {
			return $indices;
		}
		if ( 1 === count( $indices ) ) {
			if ( ! isset( $this->blocks[ $indices[0] ] ) ) {
				return $this->path_error( $path );
			}
			array_splice( $this->blocks, $indices[0], 1 );
			return true;
		}
		$last   = array_pop( $indices );
		$parent = implode( '.', $indices );
		return $this->edit_tree(
			$parent,
			static function ( array $node ) use ( $last, $path ) {
				$key = isset( $node['children'] ) ? 'children' : 'innerBlocks';
				if ( ! isset( $node[ $key ][ $last ] ) ) {
					throw new NextPress_Composer_Exception( $path, 'Block nicht gefunden' );
				}
				array_splice( $node[ $key ], $last, 1 );
				return $node;
			},
			true
		);
	}

	/** Verschiebt einen Block innerhalb derselben Ebene. @return true|WP_Error */
	public function move( string $path, int $to ) {
		$indices = self::parse_path( $path );
		if ( is_wp_error( $indices ) ) {
			return $indices;
		}
		if ( 1 === count( $indices ) ) {
			$from = $indices[0];
			if ( ! isset( $this->blocks[ $from ] ) ) {
				return $this->path_error( $path );
			}
			$block = array_splice( $this->blocks, $from, 1 );
			$to    = max( 0, min( $to, count( $this->blocks ) ) );
			array_splice( $this->blocks, $to, 0, $block );
			return true;
		}
		$from   = array_pop( $indices );
		$parent = implode( '.', $indices );
		return $this->edit_tree(
			$parent,
			static function ( array $node ) use ( $from, $to, $path ) {
				$key = isset( $node['children'] ) ? 'children' : 'innerBlocks';
				if ( ! isset( $node[ $key ][ $from ] ) ) {
					throw new NextPress_Composer_Exception( $path, 'Block nicht gefunden' );
				}
				$item = array_splice( $node[ $key ], $from, 1 );
				array_splice( $node[ $key ], max( 0, min( $to, count( $node[ $key ] ) ) ), 0, $item );
				return $node;
			},
			true
		);
	}

	/**
	 * Zerlegt den Block der obersten Ebene in Composer-Knoten, wendet $edit auf den Knoten unter
	 * $path an und komponiert den Teilbaum neu (copy-on-write).
	 *
	 * @return true|WP_Error
	 */
	private function edit_tree( string $path, callable $edit, bool $target_is_container ) {
		$indices = self::parse_path( $path );
		if ( is_wp_error( $indices ) ) {
			return $indices;
		}
		$top = array_shift( $indices );
		if ( ! isset( $this->blocks[ $top ] ) ) {
			return $this->path_error( $path );
		}
		try {
			$root = $this->decompose( $this->blocks[ $top ], (string) $top );
			$root = self::apply_at( $root, $indices, $edit, $path );
		} catch ( NextPress_Composer_Exception $e ) {
			return $this->invalid( $e );
		}
		if ( $target_is_container && null === $root ) {
			return $this->path_error( $path );
		}
		$composed = $this->compose( array( $root ) );
		if ( is_wp_error( $composed ) ) {
			return $composed;
		}
		$this->blocks[ $top ] = self::markup_block( $composed[0] );
		return true;
	}

	private static function apply_at( array $node, array $indices, callable $edit, string $path ): array {
		if ( ! $indices ) {
			return $edit( $node );
		}
		$index = array_shift( $indices );
		$key   = isset( $node['children'] ) ? 'children' : 'innerBlocks';
		if ( ! isset( $node[ $key ][ $index ] ) ) {
			throw new NextPress_Composer_Exception( $path, 'Block nicht gefunden' );
		}
		$node[ $key ][ $index ] = self::apply_at( $node[ $key ][ $index ], $indices, $edit, $path );
		return $node;
	}

	/** @return array<int, string>|WP_Error */
	private function compose( array $nodes ) {
		$nodes    = array_map( array( $this, 'normalize' ), array_values( $nodes ) );
		$composer = new NextPress_Block_Composer(
			$this->registry,
			new NextPress_WP_Cpt_Writer( 'draft', array( '_nextpress_vibe_changeset' => $this->changeset_id ) )
		);
		$out = array();
		try {
			// Probelauf ohne Schreibzugriff: alle Knoten prüfen, bevor der erste CPT entsteht.
			// (Eigene Datei: das Interface kommt aus dem Block-Plugin und existiert nur, wenn es aktiv ist.)
			require_once __DIR__ . '/class-npvc-dry-cpt-writer.php';
			( new NextPress_Block_Composer( $this->registry, new NPVC_Dry_Cpt_Writer() ) )->compose( $nodes );
			foreach ( $nodes as $node ) {
				$out[] = $composer->compose( array( $node ) );
				foreach ( $composer->created() as $created ) {
					$this->created[] = $created;
				}
			}
		} catch ( NextPress_Composer_Exception $e ) {
			return $this->invalid( $e );
		}
		return $out;
	}

	/**
	 * Korrigiert eindeutige Verwechslungen von children/innerBlocks (häufig bei kleineren Modellen):
	 * Komponente mit Kind-Blöcken, aber ohne freien Inhalt, und alle innerBlocks sind vom Kind-Typ
	 * → children; umgekehrt Core-Blöcke in children einer Komponente mit freiem Inhalt → innerBlocks.
	 * Alles andere bleibt unverändert und wird vom Composer geprüft.
	 */
	private function normalize( $node ) {
		if ( ! is_array( $node ) ) {
			return $node;
		}
		$name      = (string) ( $node['block'] ?? '' );
		$component = '' !== $name ? $this->registry->get_by_block( $name ) : null;
		$children  = is_array( $node['children'] ?? null ) ? $node['children'] : array();
		$inner     = is_array( $node['innerBlocks'] ?? null ) ? $node['innerBlocks'] : array();
		// Absatz/Überschrift mit umschließendem <p> (Inhalt ist schon Inline-HTML): auspacken.
		if ( in_array( $node['block'] ?? '', array( 'core/paragraph', 'core/heading' ), true ) && is_string( $node['content'] ?? null )
			&& preg_match( '#^\s*<p[^>]*>(.*)</p>\s*$#is', $node['content'], $m ) && ! str_contains( $m[1], '<p' ) ) {
			$node['content'] = $m[1];
		}
		if ( $component && is_array( $node['fields'] ?? null ) ) {
			// Bild als Objekt {url, alt} statt URL: URL übernehmen, alt ins Feld <name>_alt, falls vorhanden.
			$keys = array_column( (array) ( $component['fields'] ?? array() ), 'key' );
			foreach ( $node['fields'] as $key => $value ) {
				if ( is_array( $value ) && isset( $value['url'] ) && is_string( $value['url'] ) ) {
					$node['fields'][ $key ] = $value['url'];
					if ( isset( $value['alt'] ) && is_string( $value['alt'] ) && in_array( $key . '_alt', $keys, true ) && ! isset( $node['fields'][ $key . '_alt' ] ) ) {
						$node['fields'][ $key . '_alt' ] = $value['alt'];
					}
				}
			}
		}
		if ( $component ) {
			$child_block = $component['children']['block'] ?? '';
			$all_of      = static fn( array $list, callable $test ) => (bool) $list && count( array_filter( $list, $test ) ) === count( $list );
			if ( $child_block && empty( $component['innerContent'] ) && ! $children
				&& $all_of( $inner, static fn( $n ) => is_array( $n ) && ( $n['block'] ?? '' ) === $child_block ) ) {
				$node['children'] = $inner;
				unset( $node['innerBlocks'] );
			} elseif ( ! empty( $component['innerContent'] ) && empty( $component['children'] ) && ! $inner
				&& $all_of( $children, static fn( $n ) => is_array( $n ) && str_starts_with( (string) ( $n['block'] ?? '' ), 'core/' ) ) ) {
				$node['innerBlocks'] = $children;
				unset( $node['children'] );
			}
		}
		foreach ( array( 'children', 'innerBlocks' ) as $key ) {
			if ( isset( $node[ $key ] ) && is_array( $node[ $key ] ) ) {
				$node[ $key ] = array_map( array( $this, 'normalize' ), $node[ $key ] );
			}
		}
		return $node;
	}

	/** Fehler für das Modell: Status 400, mit gültigen Kandidaten bzw. Hinweis bei häufigen Verwechslungen. */
	private function invalid( NextPress_Composer_Exception $e ): WP_Error {
		$message = $e->getMessage();
		if ( str_contains( $message, 'Block nicht gefunden' ) ) {
			return $this->path_error( $e->get_path() );
		}
		if ( str_contains( $message, 'Unbekannter Block' ) ) {
			$names = array( 'core/paragraph', 'core/heading', 'core/image' );
			foreach ( $this->registry->all() as $component ) {
				$names[] = $component['blockName'];
			}
			$message .= ' Valid blocks: ' . implode( ', ', $names ) . '.';
		} elseif ( str_contains( $message, 'keinen freien Inhalt' ) ) {
			$message .= ' Hint: put the child components of this block into "children" (see components-list), not "innerBlocks".';
		} elseif ( str_contains( $message, 'keine Kind-Blöcke' ) ) {
			$message .= ' Hint: this block takes free content in "innerBlocks" (core blocks), not "children".';
		}
		return new WP_Error( 'npvc_block_invalid', $message, array( 'status' => 400 ) );
	}

	/** Platzhalter-Block mit fertigem Markup (wird in content() unverändert ausgegeben). */
	private static function markup_block( string $markup ): array {
		$parsed            = self::real_blocks( parse_blocks( $markup ) );
		$block             = $parsed[0] ?? array( 'blockName' => null, 'attrs' => array(), 'innerBlocks' => array(), 'innerHTML' => '', 'innerContent' => array() );
		$block['__markup'] = $markup;
		return $block;
	}

	/* ------------------------------------------------------------------ */
	/* Zerlegen (Block → Composer-Knoten)                                  */
	/* ------------------------------------------------------------------ */

	private function decompose( array $block, string $path ): array {
		$name      = (string) ( $block['blockName'] ?? '' );
		$component = '' !== $name ? $this->registry->get_by_block( $name ) : null;
		if ( $component ) {
			return $this->decompose_manifest( $block, $component, true, $path );
		}
		switch ( $name ) {
			case 'core/paragraph':
			case 'core/heading':
				if ( ! self::core_editable( $block ) ) {
					break;
				}
				$html = trim( (string) $block['innerHTML'] );
				$node = array(
					'block'   => $name,
					'content' => (string) preg_replace( '#^<(p|h[1-6])[^>]*>|</(p|h[1-6])>$#', '', $html ),
				);
				if ( 'core/heading' === $name ) {
					$node['level'] = (int) ( $block['attrs']['level'] ?? 2 );
				}
				return $node;
			case 'core/image':
				if ( ! self::core_editable( $block ) ) {
					break;
				}
				$image = self::image_from_html( (string) $block['innerHTML'] );
				$node  = array(
					'block' => 'core/image',
					'url'   => $image['url'],
					'alt'   => $image['alt'],
				);
				if ( isset( $block['attrs']['id'] ) ) {
					$node['id'] = (int) $block['attrs']['id'];
				}
				return $node;
		}
		throw new NextPress_Composer_Exception( $path, sprintf( 'Der Block "%s" kann per Chat nicht bearbeitet werden (nur im Editor). Er bleibt unverändert, wenn er nicht Teil der Änderung ist.', $name ?: 'Freiform' ) );
	}

	private function decompose_manifest( array $block, array $component, bool $recursive, string $path = '' ): array {
		$attrs  = (array) ( $block['attrs'] ?? array() );
		$fields = array();
		foreach ( $component['fields'] as $field ) {
			if ( array_key_exists( $field['attribute'], $attrs ) ) {
				$fields[ $field['key'] ] = $attrs[ $field['attribute'] ];
			}
		}
		$node = array(
			'block'  => $component['blockName'],
			'fields' => $fields,
		);
		if ( ! empty( $attrs['className'] ) ) {
			$node['className'] = (string) $attrs['className'];
		}
		if ( ! empty( $attrs['style']['css'] ) ) {
			$node['css'] = (string) $attrs['style']['css'];
		}
		if ( $recursive ) {
			$key = $component['children'] ? 'children' : ( $component['innerContent'] ? 'innerBlocks' : null );
			if ( $key ) {
				$node[ $key ] = array();
				foreach ( $block['innerBlocks'] as $j => $child ) {
					$node[ $key ][] = $this->decompose( $child, $path . '.' . $j );
				}
			}
		}
		return $node;
	}

	/** Core-Blöcke sind nur ohne Zusatzattribute verlustfrei zerlegbar. */
	private static function core_editable( array $block ): bool {
		$attrs   = array_keys( (array) ( $block['attrs'] ?? array() ) );
		$allowed = array(
			'core/paragraph' => array(),
			'core/heading'   => array( 'level' ),
			'core/image'     => array( 'id', 'sizeSlug', 'linkDestination' ),
		);
		$name = $block['blockName'] ?? '';
		return isset( $allowed[ $name ] ) && ! array_diff( $attrs, $allowed[ $name ] ) && empty( $block['innerBlocks'] );
	}

	/** @return array{url:string,alt:string} */
	private static function image_from_html( string $html ): array {
		$url = preg_match( '/<img[^>]*\ssrc="([^"]*)"/', $html, $m ) ? html_entity_decode( $m[1] ) : '';
		$alt = preg_match( '/<img[^>]*\salt="([^"]*)"/', $html, $m ) ? html_entity_decode( $m[1] ) : '';
		return array(
			'url' => $url,
			'alt' => $alt,
		);
	}

	/** @return array<int, int>|WP_Error */
	private static function parse_path( string $path ) {
		if ( ! preg_match( '/^\d+(\.\d+)*$/', $path ) ) {
			return new WP_Error( 'npvc_block_path', sprintf( 'Ungültiger Pfad "%s" (erwartet z. B. "2" oder "2.0").', $path ), array( 'status' => 400 ) );
		}
		return array_map( 'intval', explode( '.', $path ) );
	}

	private function path_error( string $path ): WP_Error {
		return new WP_Error( 'npvc_block_path', sprintf( 'Kein Block unter Pfad "%1$s". Gültige Pfade dieser Seite: %2$s', $path, $this->paths_hint() ), array( 'status' => 400 ) );
	}

	/** Alle Pfade der Seite mit Typ und kurzem Erkennungsmerkmal, z. B. `1.0 nextpress-block/timeline-item "2020"`. */
	public function paths_hint(): string {
		$lines = array();
		$walk  = static function ( array $items ) use ( &$walk, &$lines ) {
			foreach ( $items as $item ) {
				$label = '';
				if ( isset( $item['fields'] ) ) {
					foreach ( (array) $item['fields'] as $value ) {
						if ( is_string( $value ) && '' !== trim( $value ) ) {
							$label = $value;
							break;
						}
					}
				} elseif ( isset( $item['text'] ) ) {
					$label = $item['text'];
				}
				$label   = '' !== $label ? ' "' . mb_substr( wp_strip_all_tags( $label ), 0, 40 ) . '"' : '';
				$lines[] = $item['path'] . ' ' . $item['block'] . $label;
				if ( ! empty( $item['children'] ) ) {
					$walk( $item['children'] );
				}
			}
		};
		$walk( $this->structure() );
		return $lines ? implode( '; ', array_slice( $lines, 0, 60 ) ) : '(die Seite hat noch keine Blöcke)';
	}

	/** Kurzbeschreibung des Inhalts für Zusammenfassungen: "Hero, Timeline Container (3), Bild". */
	public function outline(): array {
		$labels = array(
			'core/paragraph' => __( 'Absatz', 'nextpress-vibe-coder' ),
			'core/heading'   => __( 'Überschrift', 'nextpress-vibe-coder' ),
			'core/image'     => __( 'Bild', 'nextpress-vibe-coder' ),
		);
		$out = array();
		foreach ( $this->blocks as $block ) {
			$name      = (string) ( $block['blockName'] ?? '' );
			$component = '' !== $name ? $this->registry->get_by_block( $name ) : null;
			$label     = $component ? $component['displayName'] : ( $labels[ $name ] ?? ( '' !== $name ? $name : __( 'Freier Inhalt', 'nextpress-vibe-coder' ) ) );
			if ( $component && $component['children'] ) {
				$label .= ' (' . count( $block['innerBlocks'] ) . ')';
			}
			$out[] = $label;
		}
		return $out;
	}
}
