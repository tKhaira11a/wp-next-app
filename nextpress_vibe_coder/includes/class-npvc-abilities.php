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
 * Werkzeuge der AI als WordPress Abilities (ADR-3), Kategorie "nextpress-vibe".
 *
 * - Jede Ability verlangt nextpress_vibe_chat plus die Capability der betroffenen Objekte.
 * - Schreibende Abilities brauchen den Kontext eines Runs (Run-Token) und erzeugen nur
 *   Changeset-Operationen; Live-Daten ändern sich erst beim Übernehmen in der UI.
 * - Übernehmen/Rückgängig sind bewusst keine Abilities.
 * - Beschreibungen sind für das Modell geschrieben (englisch, präzise); Ergebnisse sind JSON.
 */
final class NPVC_Abilities {

	const CATEGORY = 'nextpress-vibe';
	const NS       = 'nextpress-vibe/';

	public static function init(): void {
		add_action( 'wp_abilities_api_categories_init', array( __CLASS__, 'category' ) );
		add_action( 'wp_abilities_api_init', array( __CLASS__, 'register' ) );
	}

	public static function category(): void {
		wp_register_ability_category(
			self::CATEGORY,
			array(
				'label'       => __( 'NextPress Vibe-Coder', 'nextpress-vibe-coder' ),
				'description' => __( 'Werkzeuge des Vibe-Coder-Chats: Inhalte, Blöcke, Styling (als Entwurf).', 'nextpress-vibe-coder' ),
			)
		);
	}

	/* ------------------------------------------------------------------ */
	/* Kontext                                                             */
	/* ------------------------------------------------------------------ */

	/** Offenes Changeset des laufenden Runs (nur lesend, kann null sein). */
	private static function current_changeset(): ?array {
		$ctx = NPVC_Run_Token::context();
		return $ctx ? NPVC_Changesets::open_for( $ctx['conv'] ) : null;
	}

	/** @return array|WP_Error Changeset für schreibende Abilities. */
	private static function writable_changeset() {
		$ctx = NPVC_Run_Token::context();
		if ( ! $ctx ) {
			return new WP_Error( 'npvc_no_run', 'Write abilities are only available inside a Vibe-Coder chat run.' );
		}
		return NPVC_Changesets::open_or_create( $ctx['conv'], $ctx['uid'] );
	}

	private static function in_run(): bool {
		return null !== NPVC_Run_Token::context();
	}

	/**
	 * Darf der User diese Seite/diesen Beitrag bearbeiten? Sonst ein Fehler mit den Seiten, die er
	 * bearbeiten darf. „Gibt es nicht“ und „nicht erlaubt“ sind absichtlich dieselbe Meldung.
	 *
	 * @return true|WP_Error
	 */
	public static function can_edit_post( $input = null ) {
		$id   = (int) ( $input['post_id'] ?? 0 );
		$post = $id ? get_post( $id ) : null;
		if ( $post && in_array( $post->post_type, array( 'page', 'post' ), true ) && 'trash' !== $post->post_status && current_user_can( 'edit_post', $id ) ) {
			return true;
		}
		return new WP_Error(
			'npvc_post_not_found',
			sprintf( 'No editable page or post with ID %1$d. Use one of these IDs (or content-list): %2$s', $id, self::editable_posts_hint() )
		);
	}

	/** Kurzliste der für den aktuellen User bearbeitbaren Seiten/Beiträge: `75 page "Über uns" (/ueber-uns/)`. */
	private static function editable_posts_hint(): string {
		$query = new WP_Query(
			array(
				'post_type'      => array( 'page', 'post' ),
				'post_status'    => array( 'publish', 'draft', 'pending', 'private', 'future' ),
				'perm'           => 'editable',
				'posts_per_page' => 25,
				'orderby'        => 'modified',
				'order'          => 'DESC',
				'no_found_rows'  => true,
			)
		);
		$out = array();
		foreach ( $query->posts as $post ) {
			if ( ! current_user_can( 'edit_post', $post->ID ) ) {
				continue;
			}
			$out[] = sprintf( '%d %s "%s"%s', $post->ID, $post->post_type, get_the_title( $post ), 'publish' === $post->post_status ? '' : ' (' . $post->post_status . ')' );
		}
		return $out ? implode( '; ', $out ) : '(none)';
	}

	/* ------------------------------------------------------------------ */
	/* Registrierung                                                       */
	/* ------------------------------------------------------------------ */

	private static function add( string $name, array $args ): void {
		$readonly = ! empty( $args['readonly'] );
		unset( $args['readonly'] );
		$args += array(
			'category'              => self::CATEGORY,
			'required_capabilities' => array( NPVC_Roles::CAP_CHAT ),
			'meta'                  => array(),
		);
		$args['meta'] += array(
			'show_in_rest' => true,
			'annotations'  => array(
				'readonly'    => $readonly,
				'destructive' => false,
				'idempotent'  => $readonly,
			),
		);
		if ( ! isset( $args['input_schema'] ) ) {
			$args['input_schema'] = array(
				'type'       => 'object',
				'properties' => array(),
			);
		}
		// Strenges Schema nur fürs Modell (Agent nutzt es als Tool-Parameter): Block-Namen und Felder als
		// enum aus den Manifesten. WP validiert weiter gegen das lockere input_schema, damit der
		// Seiten-Editor eindeutige Verwechslungen korrigieren und verständliche Fehler liefern kann.
		// Nur für die Abilities, die neue Blöcke anlegen: das Schema kostet Kontext (lokale Modelle).
		$model_schema = in_array( $name, array( 'content-create', 'blocks-add' ), true ) ? self::model_schema( $args['input_schema'] ) : $args['input_schema'];
		if ( $model_schema !== $args['input_schema'] ) {
			$args['meta']['npvc_model_schema'] = $model_schema;
		}
		// Ohne Eingabe (z. B. GET ohne ?input) ein leeres Objekt statt null validieren.
		if ( empty( $args['input_schema']['required'] ) && ! array_key_exists( 'default', $args['input_schema'] ) ) {
			$args['input_schema']['default'] = array();
		}
		if ( ! $readonly ) {
			$inner                       = $args['permission_callback'] ?? '__return_true';
			$args['permission_callback'] = static function ( $input = null ) use ( $inner ) {
				// WP_Error des inneren Callbacks durchreichen (Meldung mit Kandidaten), nicht zu bool machen.
				return self::in_run() ? call_user_func( $inner, $input ) : false;
			};
		}
		wp_register_ability( self::NS . $name, $args );
	}

	private static function node_schema(): array {
		return array(
			'type'        => 'object',
			'description' => 'Block node. Component: {"block":"nextpress-block/<slug>","fields":{...},"children":[nodes],"innerBlocks":[nodes],"className":"","css":""}. Core: {"block":"core/paragraph","content":"inline HTML"}, {"block":"core/heading","content":"…","level":2}, {"block":"core/image","url":"…","alt":"…","id":<media id>}. Use components-list for available components, their fields and allowed children.',
			'required'    => array( 'block' ),
			'properties'  => array(
				'block'       => array( 'type' => 'string' ),
				'fields'      => array( 'type' => 'object' ),
				'children'    => array(
					'type'  => 'array',
					'items' => array( 'type' => 'object' ),
				),
				'innerBlocks' => array(
					'type'  => 'array',
					'items' => array( 'type' => 'object' ),
				),
				'className'   => array( 'type' => 'string' ),
				'css'         => array( 'type' => 'string' ),
				'content'     => array( 'type' => 'string' ),
				'level'       => array( 'type' => 'integer' ),
				'url'         => array( 'type' => 'string' ),
				'alt'         => array( 'type' => 'string' ),
				'id'          => array( 'type' => 'integer' ),
			),
		);
	}

	/** Ersetzt im Schema jedes lockere Block-Knoten-Schema durch die strenge Variante. */
	private static function model_schema( array $schema ): array {
		if ( $schema === self::node_schema() ) {
			return self::strict_node_schema( null );
		}
		foreach ( $schema as $key => $value ) {
			if ( is_array( $value ) ) {
				$schema[ $key ] = self::model_schema( $value );
			}
		}
		return $schema;
	}

	/**
	 * Knoten-Schema mit einer Variante je erlaubtem Block (anyOf, Block-Name als enum, Felder mit
	 * Typ und Pflichtangabe, keine fremden Eigenschaften). Kind-Komponenten stehen auch auf oberster
	 * Ebene zur Auswahl (blocks-add mit parent), mit Hinweis „only inside“; der Composer prüft das.
	 *
	 * @param string|null $only Nur diesen Block (Kind-Liste einer Komponente) bzw. null = oberste Ebene.
	 * @param array|null  $core Erlaubte Core-Blöcke (null = alle unterstützten).
	 */
	private static function strict_node_schema( ?string $only, ?array $core = null, int $depth = 0 ): array {
		$variants = array();
		$registry = class_exists( 'NextPress_Component_Registry' ) ? NextPress_Component_Registry::instance() : null;
		if ( $registry && $depth < 4 ) {
			foreach ( $registry->all() as $component ) {
				$name = $component['blockName'];
				if ( null !== $only && $name !== $only ) {
					continue;
				}
				$variants[] = self::component_variant( $component, $depth );
			}
		}
		if ( null === $only ) {
			$variants = array_merge( self::core_variants( $core ), $variants );
		}
		$description = 'Block node. Use only these block names and fields; child components go into "children", core blocks of components with free content into "innerBlocks".';
		return 1 === count( $variants ) ? $variants[0] : array(
			'description' => $description,
			'anyOf'       => $variants,
		);
	}

	private static function component_variant( array $component, int $depth ): array {
		$properties = array(
			'block' => array(
				'type' => 'string',
				'enum' => array( $component['blockName'] ),
			),
		);
		if ( 0 === $depth ) {
			$properties['className'] = array( 'type' => 'string' );
			$properties['css']       = array( 'type' => 'string' );
		}
		$required   = array( 'block' );
		$fields     = array();
		$must       = array();
		foreach ( $component['fields'] as $field ) {
			$fields[ $field['key'] ] = self::field_schema( $field );
			if ( ! empty( $field['required'] ) ) {
				$must[] = $field['key'];
			}
		}
		if ( $fields ) {
			$properties['fields'] = array(
				'type'                 => 'object',
				'properties'           => $fields,
				'additionalProperties' => false,
			);
			if ( $must ) {
				$properties['fields']['required'] = $must;
				$required[]                       = 'fields';
			}
		}
		if ( ! empty( $component['children'] ) ) {
			$properties['children'] = array(
				'type'  => 'array',
				'items' => self::strict_node_schema( $component['children']['block'], null, $depth + 1 ),
			);
			if ( ! empty( $component['children']['min'] ) ) {
				$properties['children']['minItems'] = (int) $component['children']['min'];
			}
			if ( ! empty( $component['children']['max'] ) ) {
				$properties['children']['maxItems'] = (int) $component['children']['max'];
			}
		}
		if ( ! empty( $component['innerContent'] ) ) {
			$allowed = $component['innerContent']['allowedBlocks'] ?? null;
			if ( is_string( $allowed ) ) {
				$allowed = array_map( 'trim', explode( ',', $allowed ) );
			}
			$properties['innerBlocks'] = array(
				'type'  => 'array',
				'items' => array( 'anyOf' => self::core_variants( is_array( $allowed ) ? $allowed : null ) ),
			);
		}
		$variant = array(
			'type'                 => 'object',
			'description'          => trim( $component['displayName'] . ': ' . ( $component['whenToUse'] ?: ( $component['description'] ?? '' ) ), ': ' )
				. ( ! empty( $component['parent'] ) && 0 === $depth ? ' Only inside "' . $component['parent'] . '" (as its child).' : '' ),
			'properties'           => $properties,
			'required'             => $required,
			'additionalProperties' => false,
		);
		return $variant;
	}

	private static function field_schema( array $field ): array {
		$label = (string) ( $field['label'] ?? $field['key'] );
		switch ( $field['type'] ) {
			case 'number':
				$out = array( 'type' => 'number' );
				foreach ( array( 'min' => 'minimum', 'max' => 'maximum' ) as $from => $to ) {
					if ( isset( $field[ $from ] ) && '' !== $field[ $from ] ) {
						$out[ $to ] = $field[ $from ];
					}
				}
				break;
			case 'boolean':
				$out = array( 'type' => 'boolean' );
				break;
			case 'enum':
				$out = array(
					'type' => 'string',
					'enum' => array_values( array_map( 'strval', array_column( (array) ( $field['options'] ?? array() ), 'value' ) ) ),
				);
				break;
			case 'media':
				$out   = array( 'type' => 'string' );
				$label .= ' (image URL from media-upload/media-list, plain string)';
				break;
			case 'url':
				$out   = array( 'type' => 'string' );
				$label .= ' (URL or site-relative path)';
				break;
			default:
				$out = array( 'type' => 'string' );
		}
		$out['description'] = $label . ( ! empty( $field['description'] ) ? '. ' . $field['description'] : '' );
		return $out;
	}

	/** @param array|null $allowed z. B. ['core/paragraph'] */
	private static function core_variants( ?array $allowed ): array {
		$all = array(
			'core/paragraph' => array(
				'properties' => array( 'content' => array( 'type' => 'string', 'description' => 'Inline HTML (b, i, a, br).' ) ),
				'required'   => array( 'content' ),
			),
			'core/heading'   => array(
				'properties' => array(
					'content' => array( 'type' => 'string' ),
					'level'   => array( 'type' => 'integer', 'minimum' => 1, 'maximum' => 6 ),
				),
				'required'   => array( 'content' ),
			),
			'core/image'     => array(
				'properties' => array(
					'url' => array( 'type' => 'string' ),
					'alt' => array( 'type' => 'string' ),
					'id'  => array( 'type' => 'integer', 'description' => 'Attachment ID from media-upload/media-list.' ),
				),
				'required'   => array( 'url' ),
			),
		);
		$out = array();
		foreach ( $all as $name => $spec ) {
			if ( null !== $allowed && ! in_array( $name, $allowed, true ) ) {
				continue;
			}
			$out[] = array(
				'type'                 => 'object',
				'properties'           => array_merge( array( 'block' => array( 'type' => 'string', 'enum' => array( $name ) ) ), $spec['properties'] ),
				'required'             => array_merge( array( 'block' ), $spec['required'] ),
				'additionalProperties' => false,
			);
		}
		return $out;
	}

	private static function nodes_schema(): array {
		return array(
			'type'     => 'array',
			'minItems' => 1,
			'maxItems' => 40,
			'items'    => self::node_schema(),
		);
	}

	private static function post_id_schema(): array {
		return array(
			'type'        => 'integer',
			'minimum'     => 1,
			'description' => 'ID of the page or post.',
		);
	}

	public static function register(): void {
		/* ---------------- Lesen ---------------- */

		self::add(
			'content-list',
			array(
				'label'               => __( 'Inhalte auflisten', 'nextpress-vibe-coder' ),
				'description'         => 'List pages or posts (including drafts proposed in the current chat). Use it to find IDs before editing.',
				'readonly'            => true,
				'input_schema'        => array(
					'type'       => 'object',
					'properties' => array(
						'type'   => array( 'type' => 'string', 'enum' => array( 'page', 'post' ), 'default' => 'page' ),
						'search' => array( 'type' => 'string', 'maxLength' => 100 ),
						'page'   => array( 'type' => 'integer', 'minimum' => 1, 'default' => 1 ),
					),
				),
				'permission_callback' => static function ( $input = null ) {
					return current_user_can( 'post' === ( $input['type'] ?? 'page' ) ? 'edit_posts' : 'edit_pages' );
				},
				'execute_callback'    => array( __CLASS__, 'content_list' ),
			)
		);

		self::add(
			'page-structure',
			array(
				'label'               => __( 'Seitenstruktur lesen', 'nextpress-vibe-coder' ),
				'description'         => 'Read a page/post: title, slug, status, template and its block tree with paths ("2", "2.0") and field values. Reflects pending (not yet applied) changes of this chat. Always call this before editing blocks of an existing page.',
				'readonly'            => true,
				'input_schema'        => array(
					'type'       => 'object',
					'required'   => array( 'post_id' ),
					'properties' => array( 'post_id' => self::post_id_schema() ),
				),
				'permission_callback' => array( __CLASS__, 'can_edit_post' ),
				'execute_callback'    => array( __CLASS__, 'page_structure' ),
			)
		);

		self::add(
			'components-list',
			array(
				'label'            => __( 'Komponenten auflisten', 'nextpress-vibe-coder' ),
				'description'      => 'List the block components available for pages: block name, description, when to use, fields (key, type, required, options), allowed children, CSS selectors for css-set (css.root, css.classes) and an example node. Also lists the supported core blocks.',
				'readonly'         => true,
				'execute_callback' => array( __CLASS__, 'components_list' ),
			)
		);

		self::add(
			'media-list',
			array(
				'label'               => __( 'Medien auflisten', 'nextpress-vibe-coder' ),
				'description'         => 'List images in the media library (id, title, url, alt text, size). Images attached in the chat are already in the library.',
				'readonly'            => true,
				'input_schema'        => array(
					'type'       => 'object',
					'properties' => array(
						'search' => array( 'type' => 'string', 'maxLength' => 100 ),
						'page'   => array( 'type' => 'integer', 'minimum' => 1, 'default' => 1 ),
					),
				),
				'permission_callback' => static fn() => current_user_can( 'upload_files' ),
				'execute_callback'    => array( __CLASS__, 'media_list' ),
			)
		);

		self::add(
			'styles-get',
			array(
				'label'               => __( 'Styles lesen', 'nextpress-vibe-coder' ),
				'description'         => 'Read the site-wide Additional CSS and the design tokens (color palette, font sizes), including pending changes of this chat.',
				'readonly'            => true,
				'permission_callback' => static fn() => current_user_can( 'edit_theme_options' ),
				'execute_callback'    => array( __CLASS__, 'styles_get' ),
			)
		);

		self::add(
			'menu-get',
			array(
				'label'               => __( 'Hauptmenü lesen', 'nextpress-vibe-coder' ),
				'description'         => 'Read the main navigation menu (items with title and postId or url, one level of children), including pending changes.',
				'readonly'            => true,
				'permission_callback' => static fn() => current_user_can( 'edit_theme_options' ),
				'execute_callback'    => array( __CLASS__, 'menu_get' ),
			)
		);

		self::add(
			'changeset-summary',
			array(
				'label'            => __( 'Offene Änderung zusammenfassen', 'nextpress-vibe-coder' ),
				'description'      => 'Show the pending change set of this chat exactly as the user will see it (generated by WordPress). Call it at the end of your work.',
				'readonly'         => true,
				'execute_callback' => static function () {
					$changeset = self::current_changeset();
					$ctx       = NPVC_Run_Token::context();
					$code      = $ctx ? NPVC_Changesets::open_for( $ctx['conv'], 'code' ) : null;
					return array(
						'changeset'     => $changeset ? NPVC_Changesets::summary( (int) $changeset['id'] ) : null,
						'codeChangeset' => $code ? NPVC_Changesets::summary( (int) $code['id'] ) : null,
					);
				},
			)
		);

		/* ---------------- Komponenten (M4) ---------------- */

		$components_cap = static fn() => NPVC_Components::can_use();
		self::add(
			'component-analyze',
			array(
				'label'               => __( 'Komponenten-Code prüfen', 'nextpress-vibe-coder' ),
				'description'         => 'Analyze a component source (source_id from the user\'s upload message, from component-write or component-edit; always the latest version is used): detects the React component, its props and own Gutenberg blocks (block.json), runs all checks (imports, forbidden APIs, editor-code rules, ESLint, tsc) and returns draft manifests, the problems and "missing": files that imports point to but that are not in the package (with candidates in the package that have the same name). Set include_code to get the source code; for single files use component-file-read.',
				'readonly'            => true,
				'input_schema'        => array(
					'type'       => 'object',
					'required'   => array( 'source_id' ),
					'properties' => array(
						'source_id'    => array( 'type' => 'integer', 'minimum' => 1 ),
						'entry'        => array( 'type' => 'string', 'maxLength' => 200, 'description' => 'Optional: file or component name to use as entry, if several components exist.' ),
						'include_code' => array( 'type' => 'boolean', 'default' => false ),
					),
				),
				'permission_callback' => $components_cap,
				'execute_callback'    => array( 'NPVC_Components', 'ability_analyze' ),
			)
		);
		self::add(
			'component-file-read',
			array(
				'label'               => __( 'Datei einer Komponente lesen', 'nextpress-vibe-coder' ),
				'description'         => 'Read one file of a component source (latest version), up to 2000 lines from offset. Use it before changing a file with component-edit.',
				'readonly'            => true,
				'input_schema'        => array(
					'type'       => 'object',
					'required'   => array( 'source_id', 'path' ),
					'properties' => array(
						'source_id' => array( 'type' => 'integer', 'minimum' => 1 ),
						'path'      => array( 'type' => 'string', 'maxLength' => 200 ),
						'offset'    => array( 'type' => 'integer', 'minimum' => 1, 'description' => 'First line (default 1).' ),
					),
				),
				'permission_callback' => $components_cap,
				'execute_callback'    => array( 'NPVC_Components', 'ability_file_read' ),
			)
		);
		self::add(
			'project-file-find',
			array(
				'label'               => __( 'Projektdatei suchen', 'nextpress-vibe-coder' ),
				'description'         => 'Check whether a file that a component imports already exists in the project (wp-next-app/src), e.g. "@/utils/cn" or "cn" or "RevealAnimation". Returns alias, exports and whether components may import it (importable). Use an existing importable file instead of copying it; everything else belongs into the package with relative imports.',
				'readonly'            => true,
				'input_schema'        => array(
					'type'       => 'object',
					'required'   => array( 'query' ),
					'properties' => array(
						'query' => array( 'type' => 'string', 'maxLength' => 200 ),
					),
				),
				'permission_callback' => $components_cap,
				'execute_callback'    => array( 'NPVC_Components', 'ability_project_find' ),
			)
		);
		self::add(
			'component-edit',
			array(
				'label'               => __( 'Komponenten-Code anpassen', 'nextpress-vibe-coder' ),
				'description'         => 'Adapt a component source (uploaded or written by you) as a new version: the upload itself stays unchanged and every change is shown to the user as a diff with your reason. Actions: write (create or replace a text file: content), replace (exact text "find", must occur once, by "replace": best for small fixes), move (also rename: to), copy (to), delete. Every change needs a short reason in the user\'s language. Stay as close to the original as possible: fix import paths, move files to where imports point, adapt to project conventions (TypeScript, BEM, GPL header for new files). Keep an uploaded Gutenberg editor (do not replace it), never create new block.json files. Small missing helper files may be written by you; they are marked "von AI erstellt". Present your plan to the user and wait for confirmation before larger edits. Returns the new analysis; nothing is built until the user applies a proposal.',
				'input_schema'        => array(
					'type'       => 'object',
					'required'   => array( 'source_id', 'changes' ),
					'properties' => array(
						'source_id' => array( 'type' => 'integer', 'minimum' => 1 ),
						'changes'   => array(
							'type'     => 'array',
							'minItems' => 1,
							'maxItems' => 40,
							'items'    => array(
								'type'       => 'object',
								'required'   => array( 'action', 'path', 'reason' ),
								'properties' => array(
									'action'  => array( 'type' => 'string', 'enum' => array( 'write', 'replace', 'move', 'copy', 'delete' ) ),
									'path'    => array( 'type' => 'string', 'maxLength' => 200 ),
									'to'      => array( 'type' => 'string', 'maxLength' => 200, 'description' => 'move/copy: target path' ),
									'content' => array( 'type' => 'string', 'maxLength' => 200000, 'description' => 'write: complete file content' ),
									'find'    => array( 'type' => 'string', 'maxLength' => 20000, 'description' => 'replace: exact text to replace (must occur once)' ),
									'replace' => array( 'type' => 'string', 'maxLength' => 20000, 'description' => 'replace: new text' ),
									'reason'  => array( 'type' => 'string', 'maxLength' => 300, 'description' => 'why (shown to the user)' ),
								),
							),
						),
					),
				),
				'permission_callback' => $components_cap,
				'execute_callback'    => array( 'NPVC_Components', 'ability_edit' ),
			)
		);
		self::add(
			'component-write',
			array(
				'label'               => __( 'Komponenten-Code schreiben', 'nextpress-vibe-coder' ),
				'description'         => 'Create a new component source from code you write (React + TypeScript, one default-exported component with a typed props interface; Tailwind classes or a BEM class "np-<slug>__element"; no fetch/process/eval; only allowed packages). Only for new components that do not exist yet: to adapt an uploaded or earlier source use component-edit. Never write Gutenberg block code (block.json, edit.js): blocks for new components are generated from the manifest. Returns the analysis like component-analyze. Nothing goes live: afterwards call component-propose.',
				'input_schema'        => array(
					'type'       => 'object',
					'required'   => array( 'name', 'files' ),
					'properties' => array(
						'name'  => array( 'type' => 'string', 'maxLength' => 100 ),
						'files' => array(
							'type'     => 'array',
							'minItems' => 1,
							'maxItems' => 20,
							'items'    => array(
								'type'       => 'object',
								'required'   => array( 'path', 'content' ),
								'properties' => array(
									'path'    => array( 'type' => 'string', 'maxLength' => 200, 'description' => 'e.g. PriceCard.tsx' ),
									'content' => array( 'type' => 'string', 'maxLength' => 200000 ),
								),
							),
						),
					),
				),
				'permission_callback' => $components_cap,
				'execute_callback'    => array( 'NPVC_Components', 'ability_write' ),
			)
		);
		self::add(
			'component-propose',
			array(
				'label'               => __( 'Komponente als Block vorschlagen', 'nextpress-vibe-coder' ),
				'description'         => 'Propose a component source (its latest version, including your component-edit changes) as a new block (a code change set the user must apply; applying builds and deploys it). manifest: the draftManifest from component-analyze, reviewed: displayName, description and whenToUse in the user\'s language, field labels. Keep slug, blockName ("nextpress-block/<slug>"), cpt.slug (snake_case, max 20) and token.name (PascalCase) consistent. Uploads with their own Gutenberg block code (block.json): pass all draftManifests (reviewed) together as manifests in one call, so parent and child blocks are validated together; keep manifest.block and the field keys; only administrators may propose and apply these. Validation errors list what to fix.',
				'input_schema'        => array(
					'type'       => 'object',
					'required'   => array( 'source_id' ),
					'properties' => array(
						'source_id' => array( 'type' => 'integer', 'minimum' => 1 ),
						'manifest'  => array( 'type' => 'object', 'description' => 'One component.' ),
						'manifests' => array(
							'type'        => 'array',
							'minItems'    => 1,
							'maxItems'    => 10,
							'items'       => array( 'type' => 'object' ),
							'description' => 'Several components from the same source (e.g. parent and child block); use instead of manifest.',
						),
					),
				),
				'permission_callback' => $components_cap,
				'execute_callback'    => array( 'NPVC_Components', 'ability_propose' ),
			)
		);
		self::add(
			'component-remove',
			array(
				'label'               => __( 'Komponente entfernen', 'nextpress-vibe-coder' ),
				'description'         => 'Propose removing an uploaded component (a code change set the user must apply; applying rebuilds the site without it, which can be undone). Only uploaded components, never built-in ones. Refused while any page, post or draft still uses its block: the error lists them, so first remove the block there (or ask the user). slug: from components-list or component-build-status.',
				'input_schema'        => array(
					'type'       => 'object',
					'required'   => array( 'slug' ),
					'properties' => array(
						'slug' => array( 'type' => 'string', 'maxLength' => 60 ),
					),
				),
				'permission_callback' => $components_cap,
				'execute_callback'    => array( 'NPVC_Components', 'ability_remove' ),
			)
		);
		self::add(
			'component-build-status',
			array(
				'label'               => __( 'Build-Status lesen', 'nextpress-vibe-coder' ),
				'description'         => 'Status of the latest component builds in this chat (queued, running with step, succeeded, failed with log) and which components exist.',
				'readonly'            => true,
				'permission_callback' => $components_cap,
				'execute_callback'    => array( 'NPVC_Components', 'ability_build_status' ),
			)
		);

		/* ---------------- Schreiben (Entwurf) ---------------- */

		self::add(
			'content-create',
			array(
				'label'               => __( 'Seite/Beitrag anlegen', 'nextpress-vibe-coder' ),
				'description'         => 'Create a new page or blog post as a draft in the pending change set, optionally with blocks. Pages use the "nextpress" template by default. It goes live only after the user clicks "Apply".',
				'input_schema'        => array(
					'type'       => 'object',
					'required'   => array( 'title' ),
					'properties' => array(
						'type'     => array( 'type' => 'string', 'enum' => array( 'page', 'post' ), 'default' => 'page' ),
						'title'    => array( 'type' => 'string', 'minLength' => 1, 'maxLength' => 200 ),
						'slug'     => array( 'type' => 'string', 'maxLength' => 200 ),
						'excerpt'  => array( 'type' => 'string', 'maxLength' => 1000 ),
						'template' => array( 'type' => 'string', 'enum' => array( 'nextpress', 'default' ), 'default' => 'nextpress' ),
						'status'   => array(
							'type'        => 'string',
							'enum'        => array( 'publish', 'draft' ),
							'default'     => 'publish',
							'description' => 'Status after the user applies the change set. Leave this out (= publish) unless the user explicitly wants an unpublished draft; the change set itself is already the draft.',
						),
						'blocks'   => array_merge( self::nodes_schema(), array( 'minItems' => 0 ) ),
					),
				),
				'permission_callback' => static function ( $input = null ) {
					return current_user_can( 'post' === ( $input['type'] ?? 'page' ) ? 'edit_posts' : 'edit_pages' );
				},
				'execute_callback'    => array( __CLASS__, 'content_create' ),
			)
		);

		self::add(
			'content-update',
			array(
				'label'               => __( 'Seite/Beitrag ändern', 'nextpress-vibe-coder' ),
				'description'         => 'Change title, slug, excerpt, template or the status after applying (publish, draft, or trash to delete) of a page/post. Live content stays unchanged until the user applies.',
				'input_schema'        => array(
					'type'       => 'object',
					'required'   => array( 'post_id' ),
					'properties' => array(
						'post_id'  => self::post_id_schema(),
						'title'    => array( 'type' => 'string', 'minLength' => 1, 'maxLength' => 200 ),
						'slug'     => array( 'type' => 'string', 'maxLength' => 200 ),
						'excerpt'  => array( 'type' => 'string', 'maxLength' => 1000 ),
						'template' => array( 'type' => 'string', 'enum' => array( 'nextpress', 'default' ) ),
						'status'   => array( 'type' => 'string', 'enum' => array( 'publish', 'draft', 'trash' ) ),
					),
				),
				'permission_callback' => array( __CLASS__, 'can_edit_post' ),
				'execute_callback'    => array( __CLASS__, 'content_update' ),
			)
		);

		self::add(
			'blocks-add',
			array(
				'label'               => __( 'Blöcke einfügen', 'nextpress-vibe-coder' ),
				'description'         => 'Insert block nodes into a page/post: at the top level (optional position, default end) or as children of the block at "parent" path (e.g. add an item to a timeline). Fields are validated against the component manifest; errors name the offending path.',
				'input_schema'        => array(
					'type'       => 'object',
					'required'   => array( 'post_id', 'blocks' ),
					'properties' => array(
						'post_id'  => self::post_id_schema(),
						'blocks'   => self::nodes_schema(),
						'position' => array( 'type' => 'integer', 'minimum' => 0 ),
						'parent'   => array( 'type' => 'string', 'pattern' => '^[0-9]+(\.[0-9]+)*$' ),
					),
				),
				'permission_callback' => array( __CLASS__, 'can_edit_post' ),
				'execute_callback'    => array( __CLASS__, 'blocks_add' ),
			)
		);

		self::add(
			'block-update',
			array(
				'label'               => __( 'Block ändern', 'nextpress-vibe-coder' ),
				'description'         => 'Change the block at "path": "fields" are merged into the existing values; "children"/"innerBlocks" replace the whole list; for core blocks use content/level/url/alt/id; "replace" swaps the whole node. Existing live block data is never modified (copy-on-write).',
				'input_schema'        => array(
					'type'       => 'object',
					'required'   => array( 'post_id', 'path' ),
					'properties' => array(
						'post_id'     => self::post_id_schema(),
						'path'        => array( 'type' => 'string', 'pattern' => '^[0-9]+(\.[0-9]+)*$' ),
						'fields'      => array( 'type' => 'object' ),
						'className'   => array( 'type' => 'string' ),
						'css'         => array( 'type' => 'string' ),
						'children'    => array(
							'type'  => 'array',
							'items' => self::node_schema(),
						),
						'innerBlocks' => array(
							'type'  => 'array',
							'items' => self::node_schema(),
						),
						'content'     => array( 'type' => 'string' ),
						'level'       => array( 'type' => 'integer', 'minimum' => 1, 'maximum' => 6 ),
						'url'         => array( 'type' => 'string' ),
						'alt'         => array( 'type' => 'string' ),
						'id'          => array( 'type' => 'integer' ),
						'replace'     => self::node_schema(),
					),
				),
				'permission_callback' => array( __CLASS__, 'can_edit_post' ),
				'execute_callback'    => array( __CLASS__, 'block_update' ),
			)
		);

		self::add(
			'block-remove',
			array(
				'label'               => __( 'Block entfernen', 'nextpress-vibe-coder' ),
				'description'         => 'Remove the block at "path" from a page/post (in the pending change set).',
				'input_schema'        => array(
					'type'       => 'object',
					'required'   => array( 'post_id', 'path' ),
					'properties' => array(
						'post_id' => self::post_id_schema(),
						'path'    => array( 'type' => 'string', 'pattern' => '^[0-9]+(\.[0-9]+)*$' ),
					),
				),
				'permission_callback' => array( __CLASS__, 'can_edit_post' ),
				'execute_callback'    => array( __CLASS__, 'block_remove' ),
			)
		);

		self::add(
			'block-move',
			array(
				'label'               => __( 'Block verschieben', 'nextpress-vibe-coder' ),
				'description'         => 'Move the block at "path" to index "to" within the same parent.',
				'input_schema'        => array(
					'type'       => 'object',
					'required'   => array( 'post_id', 'path', 'to' ),
					'properties' => array(
						'post_id' => self::post_id_schema(),
						'path'    => array( 'type' => 'string', 'pattern' => '^[0-9]+(\.[0-9]+)*$' ),
						'to'      => array( 'type' => 'integer', 'minimum' => 0 ),
					),
				),
				'permission_callback' => array( __CLASS__, 'can_edit_post' ),
				'execute_callback'    => array( __CLASS__, 'block_move' ),
			)
		);

		self::add(
			'seo-set',
			array(
				'label'               => __( 'SEO setzen', 'nextpress-vibe-coder' ),
				'description'         => 'Set the SEO title and/or meta description (Yoast) of a page/post.',
				'input_schema'        => array(
					'type'       => 'object',
					'required'   => array( 'post_id' ),
					'properties' => array(
						'post_id'     => self::post_id_schema(),
						'title'       => array( 'type' => 'string', 'maxLength' => 200 ),
						'description' => array( 'type' => 'string', 'maxLength' => 400 ),
					),
				),
				'permission_callback' => array( __CLASS__, 'can_edit_post' ),
				'execute_callback'    => array( __CLASS__, 'seo_set' ),
			)
		);

		self::add(
			'media-set-alt',
			array(
				'label'               => __( 'Alternativtext setzen', 'nextpress-vibe-coder' ),
				'description'         => 'Set the alt text of an image in the media library.',
				'input_schema'        => array(
					'type'       => 'object',
					'required'   => array( 'id', 'alt' ),
					'properties' => array(
						'id'  => array( 'type' => 'integer', 'minimum' => 1 ),
						'alt' => array( 'type' => 'string', 'maxLength' => 500 ),
					),
				),
				'permission_callback' => static function ( $input = null ) {
					$id = (int) ( $input['id'] ?? 0 );
					return current_user_can( 'upload_files' ) && 'attachment' === get_post_type( $id ) && current_user_can( 'edit_post', $id );
				},
				'execute_callback'    => array( __CLASS__, 'media_set_alt' ),
			)
		);

		self::add(
			'css-set',
			array(
				'label'               => __( 'Zusätzliches CSS setzen', 'nextpress-vibe-coder' ),
				'description'         => 'Replace the site-wide Additional CSS (send the complete new stylesheet; read it first with styles-get). Use only selectors that exist: each component\'s "css.root" (e.g. .np-component--hero) and "css.classes" (e.g. .np-hero__headline) from components-list, or a className you set on a block. Never invent class names; block names like nextpress-block/hero are not CSS classes.',
				'input_schema'        => array(
					'type'       => 'object',
					'required'   => array( 'css' ),
					'properties' => array(
						'css' => array( 'type' => 'string', 'maxLength' => 100000 ),
					),
				),
				'permission_callback' => static fn() => current_user_can( 'edit_theme_options' ),
				'execute_callback'    => array( __CLASS__, 'css_set' ),
			)
		);

		self::add(
			'menu-set',
			array(
				'label'               => __( 'Hauptmenü setzen', 'nextpress-vibe-coder' ),
				'description'         => 'Replace the main navigation. Items: {"title":"…","postId":<page id>} or {"title":"…","url":"…"}, optional "children" (one level).',
				'input_schema'        => array(
					'type'       => 'object',
					'required'   => array( 'items' ),
					'properties' => array(
						'items' => array(
							'type'     => 'array',
							'maxItems' => 30,
							'items'    => array(
								'type'       => 'object',
								'required'   => array( 'title' ),
								'properties' => array(
									'title'    => array( 'type' => 'string', 'minLength' => 1, 'maxLength' => 100 ),
									'postId'   => array( 'type' => 'integer' ),
									'url'      => array( 'type' => 'string', 'maxLength' => 500 ),
									'children' => array(
										'type'     => 'array',
										'maxItems' => 20,
										'items'    => array(
											'type'       => 'object',
											'required'   => array( 'title' ),
											'properties' => array(
												'title'  => array( 'type' => 'string', 'minLength' => 1, 'maxLength' => 100 ),
												'postId' => array( 'type' => 'integer' ),
												'url'    => array( 'type' => 'string', 'maxLength' => 500 ),
											),
										),
									),
								),
							),
						),
					),
				),
				'permission_callback' => static fn() => current_user_can( 'edit_theme_options' ),
				'execute_callback'    => array( __CLASS__, 'menu_set' ),
			)
		);

		self::add(
			'theme-set',
			array(
				'label'               => __( 'Design-Tokens setzen', 'nextpress-vibe-coder' ),
				'description'         => 'Replace the color palette and/or font sizes used by blocks (complete lists; read them first with styles-get). palette: [{"slug","name","color"}], fontSizes: [{"slug","name","size"}]. Keep existing slugs that content uses.',
				'input_schema'        => array(
					'type'       => 'object',
					'properties' => array(
						'palette'   => array(
							'type'  => 'array',
							'items' => array( 'type' => 'object' ),
						),
						'fontSizes' => array(
							'type'  => 'array',
							'items' => array( 'type' => 'object' ),
						),
					),
				),
				'permission_callback' => static fn() => current_user_can( 'edit_theme_options' ),
				'execute_callback'    => array( __CLASS__, 'theme_set' ),
			)
		);
	}

	/* ------------------------------------------------------------------ */
	/* Lesen                                                               */
	/* ------------------------------------------------------------------ */

	public static function content_list( $input = null ) {
		$type      = 'post' === ( $input['type'] ?? 'page' ) ? 'post' : 'page';
		$changeset = self::current_changeset();
		$query     = new WP_Query(
			array(
				'post_type'      => $type,
				'post_status'    => array( 'publish', 'draft', 'pending', 'private', 'future' ),
				's'              => (string) ( $input['search'] ?? '' ),
				'posts_per_page' => 50,
				'paged'          => max( 1, (int) ( $input['page'] ?? 1 ) ),
				'orderby'        => 'modified',
				'order'          => 'DESC',
			)
		);
		$items = array();
		foreach ( $query->posts as $post ) {
			// Entwürfe anderer (noch offener) Chats nicht anbieten.
			$owner = (int) get_post_meta( $post->ID, NPVC_Changesets::META_CHANGESET, true );
			if ( $owner && 'draft' === $post->post_status && ( ! $changeset || (int) $changeset['id'] !== $owner ) ) {
				$cs = NPVC_Changesets::get( $owner );
				if ( $cs && 'draft' === $cs['status'] ) {
					continue;
				}
			}
			$fields  = NPVC_Changesets::effective_fields( $changeset, $post->ID );
			$items[] = array(
				'id'       => $post->ID,
				'title'    => $fields['post_title'],
				'slug'     => $post->post_name,
				'status'   => $post->post_status,
				'template' => self::template_name( (string) $fields['page_template'] ),
				'link'     => 'publish' === $post->post_status ? (string) get_permalink( $post ) : '',
				'modified' => $post->post_modified_gmt,
				'pending'  => $changeset && ( NPVC_Changesets::is_created_in( $changeset, $post->ID ) || null !== NPVC_Changesets::pending_value( $changeset, 'post.update', 'post', $post->ID ) ),
			);
		}
		return array(
			'items' => $items,
			'total' => (int) $query->found_posts,
			'pages' => (int) $query->max_num_pages,
		);
	}

	private static function template_name( string $template ): string {
		return NPVC_Changesets::TEMPLATE_NEXT === $template ? 'nextpress' : 'default';
	}

	private static function template_value( string $name ): string {
		return 'nextpress' === $name ? NPVC_Changesets::TEMPLATE_NEXT : 'default';
	}

	public static function page_structure( $input = null ) {
		$id     = (int) $input['post_id'];
		$fields = NPVC_Changesets::effective_fields( self::current_changeset(), $id );
		if ( ! $fields ) {
			return new WP_Error( 'npvc_not_found', 'Post not found.' );
		}
		if ( ! NPVC_Page_Editor::available() ) {
			return new WP_Error( 'npvc_composer_missing', 'The NextPress block plugin is not active.' );
		}
		$editor = new NPVC_Page_Editor( (string) $fields['post_content'], 0 );
		$seo    = NPVC_Changesets::pending_value( self::current_changeset(), 'seo.set', 'post', $id ) ?? NPVC_Changesets::seo_values( $id );
		return array(
			'id'       => $id,
			'type'     => get_post_type( $id ),
			'title'    => $fields['post_title'],
			'slug'     => $fields['post_name'],
			'excerpt'  => $fields['post_excerpt'],
			'status'   => $fields['post_status'],
			'template' => self::template_name( (string) $fields['page_template'] ),
			'seo'      => $seo,
			'blocks'   => $editor->structure(),
		);
	}

	/**
	 * CSS-Ansatzpunkte einer Komponente für css-set: Root-Selektor (Wrapper im Frontend) und
	 * BEM-Klassen aus der Registry (vom Generator aus dem Quellcode gelesen). Kind-Komponenten
	 * ohne eigenen Wrapper werden über den Root ihres Eltern-Blocks angesprochen.
	 *
	 * TODO: Standardgrößen mitliefern. Das Modell kennt die aktuellen Werte nicht (sie stecken als
	 * Tailwind-Klassen im Code, z. B. np-hero__headline = text-4xl/md:text-6xl) und macht bei
	 * „größer“ Dinge oft kleiner. Idee: optionales Manifest-Feld je BEM-Klasse mit den Default-Werten
	 * (font-size, spacing) oder ein Lesezugriff auf berechnete Styles. Siehe ARCHITECTURE.md §16.1.
	 */
	private static function component_css( array $component ): array {
		$css  = is_array( $component['css'] ?? null ) ? $component['css'] : array();
		$root = $css['root'] ?? null;
		$out  = array(
			'root'    => $root,
			'classes' => array_values( (array) ( $css['classes'] ?? array() ) ),
		);
		if ( ! $root && ! empty( $component['parent'] ) && class_exists( 'NextPress_Component_Registry' ) ) {
			$parent = NextPress_Component_Registry::instance()->get_by_block( (string) $component['parent'] );
			if ( $parent && ! empty( $parent['css']['root'] ) ) {
				$out['insideParent'] = $parent['css']['root'];
			}
		}
		return $out;
	}

	public static function components_list() {
		$out = array();
		if ( class_exists( 'NextPress_Component_Registry' ) ) {
			foreach ( NextPress_Component_Registry::instance()->all() as $component ) {
				$fields = array();
				foreach ( $component['fields'] as $field ) {
					$entry = array(
						'key'   => $field['key'],
						'type'  => $field['type'],
						'label' => $field['label'] ?? $field['key'],
					);
					foreach ( array( 'required', 'default', 'min', 'max', 'description' ) as $key ) {
						if ( isset( $field[ $key ] ) && '' !== $field[ $key ] ) {
							$entry[ $key ] = $field[ $key ];
						}
					}
					if ( ! empty( $field['options'] ) ) {
						$entry['options'] = array_column( $field['options'], 'value' );
					}
					$fields[] = $entry;
				}
				$out[] = array(
					'block'        => $component['blockName'],
					'name'         => $component['displayName'],
					'description'  => $component['description'] ?? '',
					'whenToUse'    => $component['whenToUse'] ?? '',
					'onlyInside'   => $component['parent'],
					'fields'       => $fields,
					'children'     => $component['children'] ? array(
						'block' => $component['children']['block'],
						'min'   => $component['children']['min'] ?? 0,
						'max'   => $component['children']['max'] ?? null,
					) : null,
					'innerBlocks'  => $component['innerContent'] ? ( $component['innerContent']['allowedBlocks'] ?? 'core/paragraph, core/heading, core/image' ) : null,
					'css'          => self::component_css( $component ),
					'example'      => self::example_node( $component ),
				);
			}
		}
		return array(
			'components' => $out,
			'coreBlocks' => array(
				array( 'block' => 'core/paragraph', 'node' => array( 'block' => 'core/paragraph', 'content' => 'Text with <strong>inline</strong> HTML' ) ),
				array( 'block' => 'core/heading', 'node' => array( 'block' => 'core/heading', 'content' => 'Heading', 'level' => 2 ) ),
				array( 'block' => 'core/image', 'node' => array( 'block' => 'core/image', 'url' => 'https://…', 'alt' => '…', 'id' => 123 ) ),
			),
		);
	}

	/** Manifest-Beispiel ("example") als Composer-Knoten. */
	private static function example_node( array $component ): ?array {
		$example = $component['example'] ?? null;
		if ( ! is_array( $example ) ) {
			return null;
		}
		$to_node = static function ( string $block, array $data ) use ( &$to_node, $component ) {
			$node = array( 'block' => $block, 'fields' => array() );
			foreach ( $data as $key => $value ) {
				if ( 'children' === $key && is_array( $value ) && $component['children'] ) {
					$node['children'] = array_map( static fn( $c ) => $to_node( $component['children']['block'], (array) $c ), $value );
				} elseif ( 'innerBlocks' === $key ) {
					$node['innerBlocks'] = $value;
				} else {
					$node['fields'][ $key ] = $value;
				}
			}
			$node['fields'] = (object) $node['fields'];
			return $node;
		};
		return $to_node( $component['blockName'], $example );
	}

	public static function media_list( $input = null ) {
		$query = new WP_Query(
			array(
				'post_type'      => 'attachment',
				'post_status'    => 'inherit',
				'post_mime_type' => 'image',
				's'              => (string) ( $input['search'] ?? '' ),
				'posts_per_page' => 40,
				'paged'          => max( 1, (int) ( $input['page'] ?? 1 ) ),
			)
		);
		$items = array();
		foreach ( $query->posts as $post ) {
			$meta    = wp_get_attachment_metadata( $post->ID );
			$items[] = array(
				'id'     => $post->ID,
				'title'  => $post->post_title,
				'url'    => (string) wp_get_attachment_url( $post->ID ),
				'alt'    => (string) get_post_meta( $post->ID, '_wp_attachment_image_alt', true ),
				'width'  => (int) ( $meta['width'] ?? 0 ),
				'height' => (int) ( $meta['height'] ?? 0 ),
			);
		}
		return array(
			'items' => $items,
			'total' => (int) $query->found_posts,
		);
	}

	public static function styles_get() {
		$changeset = self::current_changeset();
		$css       = NPVC_Changesets::pending_value( $changeset, 'css.set', 'custom_css' );
		$theme     = NPVC_Changesets::pending_value( $changeset, 'theme.set', 'theme' );
		return array(
			'additionalCss' => null !== $css ? $css['css'] : (string) wp_get_custom_css(),
			'tokens'        => null !== $theme ? $theme['settings'] : NPVC_Theme_Settings::get(),
		);
	}

	public static function menu_get() {
		$pending = NPVC_Changesets::pending_value( self::current_changeset(), 'menu.set', 'menu' );
		return array( 'items' => null !== $pending ? $pending['items'] : NPVC_Changesets::menu_items() );
	}

	/* ------------------------------------------------------------------ */
	/* Schreiben                                                           */
	/* ------------------------------------------------------------------ */

	private static function done( array $changeset, array $extra = array() ): array {
		return array(
			'ok'          => true,
			'changesetId' => (int) $changeset['id'],
			'note'        => 'Pending until the user clicks Apply.',
		) + $extra;
	}

	public static function content_create( $input = null ) {
		$changeset = self::writable_changeset();
		if ( is_wp_error( $changeset ) ) {
			return $changeset;
		}
		$type = 'post' === ( $input['type'] ?? 'page' ) ? 'post' : 'page';
		if ( ! empty( $input['blocks'] ) && ! NPVC_Page_Editor::available() ) {
			return new WP_Error( 'npvc_composer_missing', 'The NextPress block plugin is not active.' );
		}
		// Blöcke zuerst: bei Fehlern entsteht keine (leere) Seite, das Modell kann content-create wiederholen.
		$editor = null;
		if ( ! empty( $input['blocks'] ) ) {
			$editor = new NPVC_Page_Editor( '', (int) $changeset['id'] );
			$result = $editor->insert( (array) $input['blocks'] );
			if ( is_wp_error( $result ) ) {
				return new WP_Error( $result->get_error_code(), sprintf( 'Nothing was created: %s Fix the nodes and call content-create again.', $result->get_error_message() ), array( 'status' => 400 ) );
			}
		}
		$id = NPVC_Changesets::create_post(
			$changeset,
			$type,
			array(
				'post_title'    => sanitize_text_field( (string) $input['title'] ),
				'post_name'     => sanitize_title( (string) ( $input['slug'] ?? '' ) ),
				'post_excerpt'  => sanitize_textarea_field( (string) ( $input['excerpt'] ?? '' ) ),
				'page_template' => self::template_value( (string) ( $input['template'] ?? 'nextpress' ) ),
			),
			'draft' === ( $input['status'] ?? 'publish' ) ? 'draft' : 'publish'
		);
		if ( is_wp_error( $id ) ) {
			return $id;
		}
		$structure = array();
		if ( $editor ) {
			NPVC_Changesets::update_post( $changeset, $id, array( 'post_content' => $editor->content() ) );
			$structure = $editor->structure();
		}
		return self::done( $changeset, array( 'id' => $id, 'blocks' => $structure ) );
	}

	public static function content_update( $input = null ) {
		$changeset = self::writable_changeset();
		if ( is_wp_error( $changeset ) ) {
			return $changeset;
		}
		$id     = (int) $input['post_id'];
		$status = $input['status'] ?? null;
		if ( 'publish' === $status && ! current_user_can( get_post_type_object( get_post_type( $id ) )->cap->publish_posts ) ) {
			return new WP_Error( 'npvc_forbidden', 'You may not publish this content.' );
		}
		if ( 'trash' === $status && ! current_user_can( 'delete_post', $id ) ) {
			return new WP_Error( 'npvc_forbidden', 'You may not delete this content. Ask an administrator.' );
		}
		$fields = array();
		if ( isset( $input['title'] ) ) {
			$fields['post_title'] = sanitize_text_field( (string) $input['title'] );
		}
		if ( isset( $input['slug'] ) ) {
			$fields['post_name'] = sanitize_title( (string) $input['slug'] );
		}
		if ( isset( $input['excerpt'] ) ) {
			$fields['post_excerpt'] = sanitize_textarea_field( (string) $input['excerpt'] );
		}
		if ( isset( $input['template'] ) ) {
			$fields['page_template'] = self::template_value( (string) $input['template'] );
		}
		$result = NPVC_Changesets::update_post( $changeset, $id, $fields, $status );
		return is_wp_error( $result ) ? $result : self::done( $changeset, array( 'id' => $id ) );
	}

	/** Gemeinsamer Ablauf der Block-Abilities. */
	private static function edit_blocks( $input, callable $change ) {
		$changeset = self::writable_changeset();
		if ( is_wp_error( $changeset ) ) {
			return $changeset;
		}
		if ( ! NPVC_Page_Editor::available() ) {
			return new WP_Error( 'npvc_composer_missing', 'The NextPress block plugin is not active.' );
		}
		$id     = (int) $input['post_id'];
		$fields = NPVC_Changesets::effective_fields( $changeset, $id );
		$editor = new NPVC_Page_Editor( (string) $fields['post_content'], (int) $changeset['id'] );
		$result = $change( $editor );
		if ( is_wp_error( $result ) ) {
			return $result;
		}
		$saved = NPVC_Changesets::update_post( $changeset, $id, array( 'post_content' => $editor->content() ) );
		if ( is_wp_error( $saved ) ) {
			return $saved;
		}
		return self::done( $changeset, array( 'blocks' => $editor->structure() ) );
	}

	public static function blocks_add( $input = null ) {
		return self::edit_blocks(
			$input,
			static fn( NPVC_Page_Editor $editor ) => $editor->insert(
				(array) $input['blocks'],
				isset( $input['position'] ) ? (int) $input['position'] : null,
				isset( $input['parent'] ) ? (string) $input['parent'] : null
			)
		);
	}

	public static function block_update( $input = null ) {
		$changes = array_diff_key( (array) $input, array_flip( array( 'post_id', 'path' ) ) );
		if ( ! $changes ) {
			return new WP_Error( 'npvc_empty', 'Nothing to change.' );
		}
		return self::edit_blocks( $input, static fn( NPVC_Page_Editor $editor ) => $editor->update( (string) $input['path'], $changes ) );
	}

	public static function block_remove( $input = null ) {
		return self::edit_blocks( $input, static fn( NPVC_Page_Editor $editor ) => $editor->remove( (string) $input['path'] ) );
	}

	public static function block_move( $input = null ) {
		return self::edit_blocks( $input, static fn( NPVC_Page_Editor $editor ) => $editor->move( (string) $input['path'], (int) $input['to'] ) );
	}

	public static function seo_set( $input = null ) {
		$changeset = self::writable_changeset();
		if ( is_wp_error( $changeset ) ) {
			return $changeset;
		}
		$values = array();
		if ( isset( $input['title'] ) ) {
			$values['title'] = sanitize_text_field( (string) $input['title'] );
		}
		if ( isset( $input['description'] ) ) {
			$values['description'] = sanitize_textarea_field( (string) $input['description'] );
		}
		if ( ! $values ) {
			return new WP_Error( 'npvc_empty', 'Nothing to change.' );
		}
		NPVC_Changesets::set_seo( $changeset, (int) $input['post_id'], $values );
		return self::done( $changeset );
	}

	public static function media_set_alt( $input = null ) {
		$changeset = self::writable_changeset();
		if ( is_wp_error( $changeset ) ) {
			return $changeset;
		}
		NPVC_Changesets::set_alt( $changeset, (int) $input['id'], sanitize_text_field( (string) $input['alt'] ) );
		return self::done( $changeset );
	}

	public static function css_set( $input = null ) {
		$changeset = self::writable_changeset();
		if ( is_wp_error( $changeset ) ) {
			return $changeset;
		}
		$css = (string) $input['css'];
		// Wie die Customizer-Validierung: kein Ausbruch aus dem <style>-Element.
		if ( false !== stripos( $css, '</style' ) || false !== strpos( $css, '<' ) ) {
			return new WP_Error( 'npvc_css_invalid', 'CSS must not contain "<" or "</style".' );
		}
		NPVC_Changesets::set_css( $changeset, $css );
		return self::done( $changeset );
	}

	public static function menu_set( $input = null ) {
		$changeset = self::writable_changeset();
		if ( is_wp_error( $changeset ) ) {
			return $changeset;
		}
		$clean = static function ( array $items, int $depth ) use ( &$clean ) {
			$out = array();
			foreach ( $items as $item ) {
				$entry = array( 'title' => sanitize_text_field( (string) $item['title'] ) );
				if ( ! empty( $item['postId'] ) ) {
					$post = get_post( (int) $item['postId'] );
					if ( ! $post || 'publish' !== $post->post_status && ! (int) get_post_meta( $post->ID, NPVC_Changesets::META_CHANGESET, true ) ) {
						$pages = array();
						foreach ( get_posts( array( 'post_type' => 'page', 'post_status' => 'publish', 'numberposts' => 25, 'orderby' => 'title', 'order' => 'ASC' ) ) as $page ) {
							$pages[] = sprintf( '%d "%s"', $page->ID, get_the_title( $page ) );
						}
						return new WP_Error( 'npvc_menu_invalid', sprintf( 'Menu item "%1$s": post %2$d not found or not published. Published pages: %3$s', $entry['title'], (int) $item['postId'], $pages ? implode( '; ', $pages ) : '(none)' ), array( 'status' => 400 ) );
					}
					$entry['postId'] = $post->ID;
				} else {
					$url = esc_url_raw( (string) ( $item['url'] ?? '' ) );
					if ( '' === $url ) {
						return new WP_Error( 'npvc_menu_invalid', sprintf( 'Menu item "%s" needs postId or url.', $entry['title'] ) );
					}
					$entry['url'] = $url;
				}
				$entry['children'] = array();
				if ( $depth < 1 && ! empty( $item['children'] ) ) {
					$children = $clean( (array) $item['children'], $depth + 1 );
					if ( is_wp_error( $children ) ) {
						return $children;
					}
					$entry['children'] = $children;
				}
				$out[] = $entry;
			}
			return $out;
		};
		$items = $clean( (array) $input['items'], 0 );
		if ( is_wp_error( $items ) ) {
			return $items;
		}
		NPVC_Changesets::set_menu( $changeset, $items );
		return self::done( $changeset );
	}

	public static function theme_set( $input = null ) {
		$changeset = self::writable_changeset();
		if ( is_wp_error( $changeset ) ) {
			return $changeset;
		}
		$pending  = NPVC_Changesets::pending_value( $changeset, 'theme.set', 'theme' );
		$current  = null !== $pending ? $pending['settings'] : NPVC_Theme_Settings::get();
		$settings = array(
			'palette'   => isset( $input['palette'] ) ? $input['palette'] : $current['palette'],
			'fontSizes' => isset( $input['fontSizes'] ) ? $input['fontSizes'] : $current['fontSizes'],
		);
		$valid    = NPVC_Theme_Settings::validate( $settings );
		if ( is_wp_error( $valid ) ) {
			return $valid;
		}
		NPVC_Changesets::set_theme( $changeset, $valid );
		return self::done( $changeset );
	}
}
