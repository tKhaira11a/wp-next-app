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

/** Schreibt CPT-Einträge für Blöcke. Austauschbar für Tests und Changesets (Entwurf/copy-on-write). */
interface NextPress_Cpt_Writer {
	/**
	 * @param string $cpt_slug post_type
	 * @param string $title    Titel des CPT-Posts
	 * @param array  $meta     meta_key => Wert
	 * @return int Post-ID
	 */
	public function create( string $cpt_slug, string $title, array $meta ): int;
}

final class NextPress_Composer_Exception extends RuntimeException {
	/** @var string */
	private $path;

	public function __construct( string $path, string $message ) {
		parent::__construct( $path . ': ' . $message );
		$this->path = $path;
	}

	public function get_path(): string {
		return $this->path;
	}
}

/**
 * Serverseitiger Block-Composer.
 *
 * Erzeugt aus einem Baum von Block-Beschreibungen exakt das, was der Gutenberg-Editor
 * für dieselben Blöcke erzeugen würde:
 *  - pro Manifest-Block einen CPT-Eintrag mit identischer Meta-Struktur (wie edit.js),
 *  - Block-Markup (Kommentar-Delimiter + save()-Ausgabe), das der Editor ohne
 *    Validierungsfehler öffnet.
 *
 * Eingabeformat (eine Liste von Knoten):
 *   Manifest-Block: { "block": "nextpress-block/hero", "fields": { meta_key: Wert }, "children": [Knoten],
 *                     "innerBlocks": [Knoten], "className": "…", "css": "…" }
 *   core/paragraph: { "block": "core/paragraph", "content": "HTML (inline)" }
 *   core/heading:   { "block": "core/heading", "content": "…", "level": 2 }
 *   core/image:     { "block": "core/image", "url": "…", "alt": "…", "id": 123 }
 *
 * Die Regeln für Meta und save() entsprechen src/manifest-runtime/meta.js bzw. save.js;
 * tests/composer sichert die Parität gegen @wordpress/blocks ab.
 */
final class NextPress_Block_Composer {

	const CORE_BLOCKS = array( 'core/paragraph', 'core/heading', 'core/image' );

	/** @var NextPress_Component_Registry */
	private $registry;

	/** @var NextPress_Cpt_Writer */
	private $writer;

	/** @var callable(string): string Bereinigt Inline-HTML (Absätze, Überschriften). */
	private $sanitize_html;

	/** @var callable(string): string Bereinigt URLs. */
	private $sanitize_url;

	/** @var array<int, array{cpt: string, id: int, block: string}> */
	private $created = array();

	/**
	 * @param array $options sanitize_html, sanitize_url (callables)
	 */
	public function __construct( NextPress_Component_Registry $registry, NextPress_Cpt_Writer $writer, array $options = array() ) {
		$this->registry      = $registry;
		$this->writer        = $writer;
		$this->sanitize_html = $options['sanitize_html'] ?? ( function_exists( 'wp_kses_post' ) ? 'wp_kses_post' : array( self::class, 'escape_text' ) );
		$this->sanitize_url  = $options['sanitize_url'] ?? ( function_exists( 'esc_url_raw' ) ? 'esc_url_raw' : array( self::class, 'basic_url' ) );
	}

	/**
	 * @param array $nodes Liste von Knoten
	 * @return string post_content
	 * @throws NextPress_Composer_Exception Bei ungültiger Eingabe (vor dem ersten Schreibzugriff wird alles validiert).
	 */
	public function compose( array $nodes ): string {
		$this->created = array();
		foreach ( array_values( $nodes ) as $i => $node ) {
			$this->validate_node( $node, "blocks[$i]", null );
		}
		$parts = array();
		foreach ( array_values( $nodes ) as $node ) {
			$parts[] = $this->compose_node( $node )['markup'];
		}
		return implode( "\n\n", $parts );
	}

	/** @return array<int, array{cpt: string, id: int, block: string}> In dieser Komposition angelegte CPT-Einträge. */
	public function created(): array {
		return $this->created;
	}

	/* ------------------------------------------------------------------ */
	/* Validierung                                                         */
	/* ------------------------------------------------------------------ */

	private function validate_node( $node, string $path, ?array $parent ): void {
		if ( ! is_array( $node ) || ! is_string( $node['block'] ?? null ) ) {
			throw new NextPress_Composer_Exception( $path, 'Knoten braucht "block"' );
		}
		$name = $node['block'];

		if ( in_array( $name, self::CORE_BLOCKS, true ) ) {
			$this->validate_core( $node, $path );
			return;
		}

		$component = $this->registry->get_by_block( $name );
		if ( null === $component ) {
			throw new NextPress_Composer_Exception( $path, "Unbekannter Block \"$name\"" );
		}
		if ( $component['parent'] && ( null === $parent || $parent['blockName'] !== $component['parent'] ) ) {
			throw new NextPress_Composer_Exception( $path, "\"$name\" ist nur innerhalb von \"{$component['parent']}\" erlaubt" );
		}

		$allowed = array( 'block', 'fields', 'children', 'innerBlocks', 'className', 'css' );
		foreach ( array_keys( $node ) as $key ) {
			if ( ! in_array( $key, $allowed, true ) ) {
				throw new NextPress_Composer_Exception( $path, "Unbekannte Eigenschaft \"$key\"" );
			}
		}

		$fields = $node['fields'] ?? array();
		if ( ! is_array( $fields ) ) {
			throw new NextPress_Composer_Exception( "$path.fields", 'muss ein Objekt sein' );
		}
		$known = array();
		foreach ( $component['fields'] as $field ) {
			$known[ $field['key'] ] = $field;
		}
		foreach ( $fields as $key => $value ) {
			if ( ! isset( $known[ $key ] ) ) {
				throw new NextPress_Composer_Exception( "$path.fields.$key", 'unbekanntes Feld (erlaubt: ' . implode( ', ', array_keys( $known ) ) . ')' );
			}
			$this->coerce( $known[ $key ], $value, "$path.fields.$key" );
		}
		foreach ( $known as $key => $field ) {
			if ( ! empty( $field['required'] ) && ( ! array_key_exists( $key, $fields ) || '' === $fields[ $key ] || null === $fields[ $key ] ) ) {
				throw new NextPress_Composer_Exception( "$path.fields.$key", 'Pflichtfeld' );
			}
		}

		$children = $node['children'] ?? array();
		$inner    = $node['innerBlocks'] ?? array();
		if ( ! is_array( $children ) || ! is_array( $inner ) ) {
			throw new NextPress_Composer_Exception( $path, 'children/innerBlocks müssen Listen sein' );
		}
		if ( $children && ! $component['children'] ) {
			throw new NextPress_Composer_Exception( "$path.children", "\"$name\" hat keine Kind-Blöcke" );
		}
		if ( $inner && ! $component['innerContent'] ) {
			throw new NextPress_Composer_Exception( "$path.innerBlocks", "\"$name\" hat keinen freien Inhalt" );
		}
		if ( $component['children'] ) {
			$min = (int) ( $component['children']['min'] ?? 0 );
			$max = $component['children']['max'] ?? null;
			if ( count( $children ) < $min ) {
				throw new NextPress_Composer_Exception( "$path.children", "mindestens $min Kind-Blöcke nötig" );
			}
			if ( null !== $max && count( $children ) > $max ) {
				throw new NextPress_Composer_Exception( "$path.children", "höchstens $max Kind-Blöcke erlaubt" );
			}
			foreach ( array_values( $children ) as $i => $child ) {
				if ( ( $child['block'] ?? null ) !== $component['children']['block'] ) {
					throw new NextPress_Composer_Exception( "$path.children[$i]", "erwartet \"{$component['children']['block']}\"" );
				}
				$this->validate_node( $child, "$path.children[$i]", $component );
			}
		}
		if ( $component['innerContent'] ) {
			$allowed_inner = $component['innerContent']['allowedBlocks'] ?? null;
			foreach ( array_values( $inner ) as $i => $child ) {
				$child_name = is_array( $child ) ? ( $child['block'] ?? '' ) : '';
				if ( is_array( $allowed_inner ) && ! in_array( $child_name, $allowed_inner, true ) ) {
					throw new NextPress_Composer_Exception( "$path.innerBlocks[$i]", "\"$child_name\" ist hier nicht erlaubt" );
				}
				$this->validate_node( $child, "$path.innerBlocks[$i]", null );
			}
		}
		foreach ( array( 'className', 'css' ) as $key ) {
			if ( isset( $node[ $key ] ) && ! is_string( $node[ $key ] ) ) {
				throw new NextPress_Composer_Exception( "$path.$key", 'muss ein String sein' );
			}
		}
		if ( isset( $node['className'] ) && ! preg_match( '/^[A-Za-z0-9_\- ]*$/', $node['className'] ) ) {
			throw new NextPress_Composer_Exception( "$path.className", 'nur Buchstaben, Ziffern, - und _ erlaubt' );
		}
	}

	private function validate_core( array $node, string $path ): void {
		switch ( $node['block'] ) {
			case 'core/paragraph':
			case 'core/heading':
				if ( ! is_string( $node['content'] ?? null ) ) {
					throw new NextPress_Composer_Exception( "$path.content", 'Text erforderlich' );
				}
				if ( 'core/heading' === $node['block'] && isset( $node['level'] ) && ( ! is_int( $node['level'] ) || $node['level'] < 1 || $node['level'] > 6 ) ) {
					throw new NextPress_Composer_Exception( "$path.level", '1 bis 6' );
				}
				break;
			case 'core/image':
				if ( ! is_string( $node['url'] ?? null ) || '' === $node['url'] ) {
					throw new NextPress_Composer_Exception( "$path.url", 'URL erforderlich' );
				}
				if ( isset( $node['id'] ) && ! is_int( $node['id'] ) ) {
					throw new NextPress_Composer_Exception( "$path.id", 'muss eine Attachment-ID sein' );
				}
				break;
		}
	}

	/** Wandelt einen Feldwert in den Attributtyp um (wirft bei unpassendem Typ). */
	private function coerce( array $field, $value, string $path ) {
		if ( null === $value ) {
			return null;
		}
		switch ( $field['attributeType'] ) {
			case 'number':
				if ( ! is_int( $value ) && ! is_float( $value ) && ! ( is_string( $value ) && is_numeric( $value ) ) ) {
					throw new NextPress_Composer_Exception( $path, 'Zahl erwartet' );
				}
				$number = $value + 0;
				if ( isset( $field['min'] ) && $number < $field['min'] ) {
					throw new NextPress_Composer_Exception( $path, "mindestens {$field['min']}" );
				}
				if ( isset( $field['max'] ) && $number > $field['max'] ) {
					throw new NextPress_Composer_Exception( $path, "höchstens {$field['max']}" );
				}
				return $number;
			case 'boolean':
				if ( ! is_bool( $value ) ) {
					throw new NextPress_Composer_Exception( $path, 'true/false erwartet' );
				}
				return $value;
			default:
				if ( ! is_string( $value ) ) {
					throw new NextPress_Composer_Exception( $path, 'Text erwartet' );
				}
				if ( 'enum' === $field['type'] ) {
					$values = array_column( $field['options'] ?? array(), 'value' );
					if ( ! in_array( $value, $values, true ) ) {
						throw new NextPress_Composer_Exception( $path, 'erlaubt: ' . implode( ', ', $values ) );
					}
				}
				if ( in_array( $field['type'], array( 'url', 'media' ), true ) && '' !== $value ) {
					$clean = (string) call_user_func( $this->sanitize_url, $value );
					if ( '' === $clean ) {
						throw new NextPress_Composer_Exception( $path, 'ungültige URL' );
					}
					return $clean;
				}
				return $value;
		}
	}

	/* ------------------------------------------------------------------ */
	/* Komposition                                                         */
	/* ------------------------------------------------------------------ */

	/**
	 * @return array{markup: string, save: string, cptId: ?int}
	 */
	private function compose_node( array $node ): array {
		if ( in_array( $node['block'], self::CORE_BLOCKS, true ) ) {
			return $this->compose_core( $node );
		}
		$component = $this->registry->get_by_block( $node['block'] );

		// Kinder bzw. freier Inhalt zuerst: der Eltern-CPT braucht deren IDs.
		$inner_nodes = $component['children'] ? ( $node['children'] ?? array() ) : ( $node['innerBlocks'] ?? array() );
		$inner       = array();
		foreach ( $inner_nodes as $child ) {
			$inner[] = $this->compose_node( $child );
		}

		$attributes = $this->block_attributes( $component, $node );
		$meta       = $this->build_meta( $component, $attributes, $inner );

		$cpt_id          = $this->writer->create( $component['cpt']['slug'], '$-' . $component['slug'] . '-' . self::uuid4(), $meta );
		$this->created[] = array(
			'cpt'   => $component['cpt']['slug'],
			'id'    => $cpt_id,
			'block' => $component['blockName'],
		);

		$attributes = array( 'cptId' => $cpt_id ) + $attributes;
		$save       = $this->save_content( $component, $cpt_id, $inner );

		return array(
			'markup' => self::delimit( $component['blockName'], $this->ordered_attributes( $component, $attributes ), $save ),
			'save'   => $save,
			'cptId'  => $cpt_id,
		);
	}

	/** Block-Attribute (ohne cptId) aus Feldern, Defaults, className und css. */
	private function block_attributes( array $component, array $node ): array {
		$attributes = array();
		$fields     = $node['fields'] ?? array();
		foreach ( $component['fields'] as $field ) {
			if ( array_key_exists( $field['key'], $fields ) ) {
				$value = $this->coerce( $field, $fields[ $field['key'] ], $field['key'] );
			} elseif ( array_key_exists( 'default', $field ) ) {
				$value = $field['default'];
			} else {
				continue;
			}
			if ( null !== $value ) {
				$attributes[ $field['attribute'] ] = $value;
			}
		}
		if ( ! empty( $node['className'] ) ) {
			$attributes['className'] = trim( $node['className'] );
		}
		if ( isset( $node['css'] ) && '' !== $node['css'] ) {
			$attributes['style'] = array( 'css' => self::clean_css( $node['css'] ) );
		}
		return $attributes;
	}

	/** Reihenfolge wie Gutenbergs Serializer: block.json-Reihenfolge, danach Support-Attribute. */
	private function ordered_attributes( array $component, array $attributes ): array {
		$ordered = array();
		foreach ( array_merge( $component['blockAttributeOrder'], array( 'className', 'style' ) ) as $key ) {
			if ( array_key_exists( $key, $attributes ) ) {
				$ordered[ $key ] = $attributes[ $key ];
			}
		}
		return $ordered;
	}

	/** Entspricht buildMeta() in src/manifest-runtime/meta.js. */
	private function build_meta( array $component, array $attributes, array $inner ): array {
		$meta = array( 'attributes' => self::json( (object) $attributes ) );
		foreach ( $component['fields'] as $field ) {
			$value = array_key_exists( $field['attribute'], $attributes ) ? $attributes[ $field['attribute'] ] : ( $field['default'] ?? null );
			$meta_value = self::to_meta_value( $field, $value );
			if ( null !== $meta_value ) {
				$meta[ $field['key'] ] = $meta_value;
			}
		}
		$ids = self::json( array_map( static function ( $c ) {
			return $c['cptId'] ? $c['cptId'] : null;
		}, $inner ) );
		if ( $component['children'] ) {
			$meta[ $component['children']['idsMetaKey'] ] = $ids;
		}
		if ( $component['innerContent'] ) {
			$meta[ $component['innerContent']['contentMetaKey'] ] = implode( '', array_map( static function ( $c ) {
				return self::strip_block_comments( $c['save'] );
			}, $inner ) );
			if ( ! empty( $component['innerContent']['idsMetaKey'] ) ) {
				$meta[ $component['innerContent']['idsMetaKey'] ] = $ids;
			}
		}
		return $meta;
	}

	private static function to_meta_value( array $field, $value ) {
		$type = $field['metaType'];
		if ( null === $value ) {
			return 'string' === $type ? '' : null;
		}
		if ( 'number' === $type ) {
			return is_numeric( $value ) ? $value + 0 : null;
		}
		if ( 'boolean' === $type ) {
			return (bool) $value;
		}
		if ( is_bool( $value ) ) {
			return $value ? 'true' : 'false';
		}
		return (string) $value;
	}

	/** Entspricht createSave() in src/manifest-runtime/save.js. */
	private function save_content( array $component, int $cpt_id, array $inner ): string {
		$name        = $component['token']['name'];
		$inner_html  = implode( "\n\n", array_column( $inner, 'markup' ) );
		if ( 'wrapped' === $component['token']['style'] ) {
			return '[$' . $name . ':' . $cpt_id . '/]<div>' . $inner_html . '</div>[/' . $name . ':' . $cpt_id . ']';
		}
		return '[$' . $name . ':' . $cpt_id . ']' . $inner_html;
	}

	/* ------------------------------------------------------------------ */
	/* Core-Blöcke                                                         */
	/* ------------------------------------------------------------------ */

	private function compose_core( array $node ): array {
		switch ( $node['block'] ) {
			case 'core/paragraph':
				$save  = '<p>' . call_user_func( $this->sanitize_html, $node['content'] ) . '</p>';
				$attrs = array();
				break;
			case 'core/heading':
				$level = (int) ( $node['level'] ?? 2 );
				$save  = '<h' . $level . ' class="wp-block-heading">' . call_user_func( $this->sanitize_html, $node['content'] ) . '</h' . $level . '>';
				$attrs = 2 === $level ? array() : array( 'level' => $level );
				break;
			case 'core/image':
			default:
				$url   = (string) call_user_func( $this->sanitize_url, $node['url'] );
				$alt   = (string) ( $node['alt'] ?? '' );
				$attrs = array();
				$img   = '<img src="' . self::escape_attribute( $url ) . '" alt="' . self::escape_attribute( $alt ) . '"';
				if ( isset( $node['id'] ) ) {
					$attrs['id'] = $node['id'];
					$img        .= ' class="wp-image-' . (int) $node['id'] . '"';
				}
				$attrs['sizeSlug']        = 'large';
				$attrs['linkDestination'] = 'none';
				$save = '<figure class="wp-block-image size-large">' . $img . '/></figure>';
				break;
		}
		return array(
			'markup' => self::delimit( $node['block'], $attrs, $save ),
			'save'   => $save,
			'cptId'  => null,
		);
	}

	/* ------------------------------------------------------------------ */
	/* Serialisierung (identisch zu @wordpress/blocks)                     */
	/* ------------------------------------------------------------------ */

	public static function delimit( string $block_name, array $attributes, string $content ): string {
		$name       = 0 === strpos( $block_name, 'core/' ) ? substr( $block_name, 5 ) : $block_name;
		$serialized = $attributes ? self::serialize_attributes( $attributes ) . ' ' : '';
		if ( '' === $content ) {
			return "<!-- wp:$name $serialized/-->";
		}
		return "<!-- wp:$name $serialized-->\n" . $content . "\n<!-- /wp:$name -->";
	}

	/** Wie serializeAttributes() in @wordpress/blocks bzw. serialize_block_attributes() in WP. */
	public static function serialize_attributes( array $attributes ): string {
		$encoded = self::json( (object) $attributes );
		$encoded = str_replace( '--', '\\u002d\\u002d', $encoded );
		$encoded = str_replace( '<', '\\u003c', $encoded );
		$encoded = str_replace( '>', '\\u003e', $encoded );
		$encoded = str_replace( '&', '\\u0026', $encoded );
		return str_replace( '\\"', '\\u0022', $encoded );
	}

	public static function json( $value ): string {
		return (string) json_encode( $value, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE );
	}

	public static function strip_block_comments( string $html ): string {
		return (string) preg_replace( '/\n\s*\n/', "\n", (string) preg_replace( '/<!--[^>]*-->/', '', $html ) );
	}

	/** Wie escapeAttribute() in @wordpress/escape-html. */
	public static function escape_attribute( string $value ): string {
		$value = (string) preg_replace( '/&(?!([a-z0-9]+|#[0-9]+|#x[a-f0-9]+);)/i', '&amp;', $value );
		return str_replace( '"', '&quot;', $value );
	}

	public static function escape_text( string $value ): string {
		return htmlspecialchars( $value, ENT_NOQUOTES, 'UTF-8' );
	}

	public static function basic_url( string $url ): string {
		$url = trim( $url );
		return preg_match( '#^(https?://|/)[^\s"<>]*$#i', $url ) ? $url : '';
	}

	/** Additional CSS ohne Selektoren: keine Klammern, keine Tags. */
	private static function clean_css( string $css ): string {
		return trim( str_replace( array( '{', '}', '<', '>' ), '', $css ) );
	}

	private static function uuid4(): string {
		$data    = random_bytes( 16 );
		$data[6] = chr( ord( $data[6] ) & 0x0f | 0x40 );
		$data[8] = chr( ord( $data[8] ) & 0x3f | 0x80 );
		return vsprintf( '%s%s-%s-%s-%s-%s%s%s', str_split( bin2hex( $data ), 4 ) );
	}
}

/** Schreibt Block-CPTs per wp_insert_post (Status konfigurierbar: publish im Editor-Äquivalent, draft für Changesets). */
final class NextPress_WP_Cpt_Writer implements NextPress_Cpt_Writer {
	/** @var string */
	private $status;

	/** @var array<string, mixed> */
	private $extra_meta;

	public function __construct( string $status = 'publish', array $extra_meta = array() ) {
		$this->status     = $status;
		$this->extra_meta = $extra_meta;
	}

	public function create( string $cpt_slug, string $title, array $meta ): int {
		$id = wp_insert_post(
			array(
				'post_type'   => $cpt_slug,
				'post_title'  => $title,
				'post_status' => $this->status,
				'meta_input'  => $meta + $this->extra_meta,
			),
			true
		);
		if ( is_wp_error( $id ) ) {
			throw new NextPress_Composer_Exception( $cpt_slug, $id->get_error_message() );
		}
		return (int) $id;
	}
}
