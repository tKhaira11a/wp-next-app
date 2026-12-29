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
 * Komponenten-Pipeline (M4, ADR-4): Quelle (Upload oder AI-Code) → Analyse → Manifest-Vorschlag
 * (Code-Changeset, Art "code") → Übernehmen = Build-Job → vibe-builder baut, schaltet um, meldet
 * zurück → Rückgängig = Rollback-Job.
 *
 * Quellen liegen in der Datenbank (nie im Webroot); WordPress führt keinen Komponenten-Code aus.
 * Changeset-Status: draft → building → applied | failed; applied → reverting → reverted.
 */
final class NPVC_Components {

	const ABILITIES       = array( 'component-analyze', 'component-write', 'component-propose', 'component-remove', 'component-build-status' );
	const MAX_BYTES       = 5242880;
	const MAX_ENTRIES     = 200;
	const UPLOAD_EXT      = '/\.(tsx|ts|jsx|js|css|scss|svg|png|jpe?g|webp|gif|woff2|json|zip)$/i';
	const STALE_AFTER     = 3600;
	const QUEUE_TIMEOUT   = 900;
	const PACKAGES_OPTION = 'npvc_packages';
	const PACKAGE_NAME_RE = '/^(@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/';
	const PACKAGE_VER_RE  = '/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/';

	public static function init(): void {
		add_filter( 'rest_post_dispatch', array( __CLASS__, 'hide_abilities' ), 10, 3 );
		add_action( 'npvc_gc', array( __CLASS__, 'gc' ) );
	}

	/** Komponenten-Werkzeuge nur zeigen, wer Komponenten anlegen darf (der Agent liest diese Liste). */
	public static function hide_abilities( $response, $server, $request ) {
		if ( ! $response instanceof WP_REST_Response || '/wp-abilities/v1/abilities' !== $request->get_route() || current_user_can( NPVC_Roles::CAP_COMPONENTS ) ) {
			return $response;
		}
		$data = $response->get_data();
		if ( is_array( $data ) ) {
			$names = array_map( static fn( $n ) => NPVC_Abilities::NS . $n, self::ABILITIES );
			$response->set_data( array_values( array_filter( $data, static fn( $a ) => ! in_array( $a['name'] ?? '', $names, true ) ) ) );
		}
		return $response;
	}

	/* ------------------------------------------------------------------ */
	/* Quellen                                                             */
	/* ------------------------------------------------------------------ */

	/**
	 * @param array<int, array{path:string,data:string}> $files Binärdaten.
	 * @return int|WP_Error
	 */
	public static function store_source( int $user_id, int $conversation_id, string $kind, string $name, array $files ) {
		if ( ! $files ) {
			return new WP_Error( 'npvc_source_empty', __( 'Keine Dateien gefunden.', 'nextpress-vibe-coder' ), array( 'status' => 400 ) );
		}
		$total = 0;
		$out   = array();
		foreach ( $files as $file ) {
			$total += strlen( $file['data'] );
			$out[]  = array(
				'path'    => (string) $file['path'],
				'content' => base64_encode( $file['data'] ), // phpcs:ignore WordPress.PHP.DiscouragedPHPFunctions
			);
		}
		if ( $total > self::MAX_BYTES ) {
			return new WP_Error( 'npvc_source_size', __( 'Die Dateien sind zusammen zu groß (max. 5 MB).', 'nextpress-vibe-coder' ), array( 'status' => 413 ) );
		}
		global $wpdb;
		$wpdb->insert(
			NPVC_Db::table( 'component_sources' ),
			array(
				'user_id'         => $user_id,
				'conversation_id' => $conversation_id,
				'kind'            => 'ai' === $kind ? 'ai' : 'upload',
				'name'            => mb_substr( sanitize_text_field( $name ), 0, 200 ),
				'files'           => (string) wp_json_encode( $out ),
				'created_at'      => NPVC_Db::now(),
			)
		);
		return (int) $wpdb->insert_id;
	}

	public static function source( int $id ): ?array {
		global $wpdb;
		$row = $wpdb->get_row( $wpdb->prepare( 'SELECT * FROM ' . NPVC_Db::table( 'component_sources' ) . ' WHERE id = %d', $id ), ARRAY_A ); // phpcs:ignore
		if ( ! $row ) {
			return null;
		}
		$row['files']    = (array) json_decode( (string) $row['files'], true );
		$row['analysis'] = $row['analysis'] ? json_decode( (string) $row['analysis'], true ) : null;
		return $row;
	}

	/** Quelle des aktuellen Users in dieser Unterhaltung, sonst Fehler mit den gültigen IDs. @return array|WP_Error */
	public static function own_source( int $id, int $conversation_id ) {
		$source = $id ? self::source( $id ) : null;
		if ( $source && (int) $source['user_id'] === get_current_user_id() && (int) $source['conversation_id'] === $conversation_id ) {
			return $source;
		}
		global $wpdb;
		$rows = (array) $wpdb->get_results( // phpcs:ignore
			$wpdb->prepare( 'SELECT id, name, kind FROM ' . NPVC_Db::table( 'component_sources' ) . ' WHERE conversation_id = %d AND user_id = %d ORDER BY id DESC LIMIT 10', $conversation_id, get_current_user_id() ), // phpcs:ignore
			ARRAY_A
		);
		$hint = implode( '; ', array_map( static fn( $r ) => sprintf( '%d "%s" (%s)', $r['id'], $r['name'], $r['kind'] ), $rows ) );
		return new WP_Error( 'npvc_source_not_found', sprintf( 'No component source with ID %1$d in this chat. Valid source_id values: %2$s', $id, '' !== $hint ? $hint : '(none: ask the user to upload a .tsx/.zip, or write code with component-write)' ), array( 'status' => 404 ) );
	}

	/**
	 * Hochgeladene Datei(en) aus $_FILES lesen; ZIP wird im Speicher entpackt (keine Dateien auf der Platte).
	 *
	 * @param array<string, mixed> $file_params WP_REST_Request::get_file_params().
	 * @return array{name:string,files:array}|WP_Error
	 */
	public static function read_upload( array $file_params ) {
		$uploads = array();
		foreach ( $file_params as $param ) {
			if ( is_array( $param['name'] ?? null ) ) {
				foreach ( array_keys( $param['name'] ) as $i ) {
					$uploads[] = array(
						'name'     => $param['name'][ $i ],
						'tmp_name' => $param['tmp_name'][ $i ],
						'error'    => $param['error'][ $i ],
						'size'     => $param['size'][ $i ],
					);
				}
			} elseif ( isset( $param['name'] ) ) {
				$uploads[] = $param;
			}
		}
		if ( ! $uploads || count( $uploads ) > 60 ) {
			return new WP_Error( 'npvc_upload', __( 'Bitte eine .tsx-Datei oder ein .zip-Archiv hochladen.', 'nextpress-vibe-coder' ), array( 'status' => 400 ) );
		}
		$files = array();
		$total = 0;
		foreach ( $uploads as $upload ) {
			$name = sanitize_file_name( wp_basename( (string) $upload['name'] ) );
			if ( UPLOAD_ERR_OK !== (int) $upload['error'] || ! is_uploaded_file( (string) $upload['tmp_name'] ) ) {
				return new WP_Error( 'npvc_upload', __( 'Der Upload ist fehlgeschlagen (Datei zu groß?).', 'nextpress-vibe-coder' ), array( 'status' => 400 ) );
			}
			if ( ! preg_match( self::UPLOAD_EXT, $name ) ) {
				/* translators: %s: Dateiname */
				return new WP_Error( 'npvc_upload_type', sprintf( __( '%s: Dateityp nicht erlaubt (erlaubt: .tsx, .ts, .jsx, .js, .css, Bilder, .zip).', 'nextpress-vibe-coder' ), $name ), array( 'status' => 400 ) );
			}
			$total += (int) $upload['size'];
			if ( $total > self::MAX_BYTES ) {
				return new WP_Error( 'npvc_source_size', __( 'Die Dateien sind zusammen zu groß (max. 5 MB).', 'nextpress-vibe-coder' ), array( 'status' => 413 ) );
			}
			if ( preg_match( '/\.zip$/i', $name ) ) {
				$unzipped = self::unzip( (string) $upload['tmp_name'] );
				if ( is_wp_error( $unzipped ) ) {
					return $unzipped;
				}
				$files = array_merge( $files, $unzipped );
			} else {
				$files[] = array(
					'path' => $name,
					'data' => (string) file_get_contents( (string) $upload['tmp_name'] ), // phpcs:ignore WordPress.WP.AlternativeFunctions
				);
			}
		}
		return array(
			'name'  => sanitize_file_name( wp_basename( (string) $uploads[0]['name'] ) ),
			'files' => $files,
		);
	}

	/** @return array<int, array{path:string,data:string}>|WP_Error */
	private static function unzip( string $path ) {
		if ( ! class_exists( 'ZipArchive' ) ) {
			return new WP_Error( 'npvc_zip', __( 'ZIP-Archive werden auf diesem Server nicht unterstützt. Bitte die Dateien einzeln hochladen.', 'nextpress-vibe-coder' ), array( 'status' => 400 ) );
		}
		$zip = new ZipArchive();
		if ( true !== $zip->open( $path, ZipArchive::RDONLY ) ) {
			return new WP_Error( 'npvc_zip', __( 'Das ZIP-Archiv kann nicht gelesen werden.', 'nextpress-vibe-coder' ), array( 'status' => 400 ) );
		}
		if ( $zip->numFiles > self::MAX_ENTRIES ) {
			$zip->close();
			return new WP_Error( 'npvc_zip', __( 'Das ZIP-Archiv enthält zu viele Dateien.', 'nextpress-vibe-coder' ), array( 'status' => 400 ) );
		}
		$files = array();
		$total = 0;
		for ( $i = 0; $i < $zip->numFiles; $i++ ) {
			$stat = $zip->statIndex( $i );
			$name = (string) ( $stat['name'] ?? '' );
			if ( '' === $name || str_ends_with( $name, '/' ) || preg_match( '#(^|/)(__MACOSX/|\._|\.DS_Store$)#', $name ) ) {
				continue;
			}
			if ( preg_match( '#(^|/)node_modules/#', $name ) ) {
				$zip->close();
				return new WP_Error( 'npvc_zip', __( 'Bitte das Archiv ohne node_modules hochladen.', 'nextpress-vibe-coder' ), array( 'status' => 400 ) );
			}
			$size   = (int) ( $stat['size'] ?? 0 );
			$total += $size;
			// Zip-Bomben: unkomprimierte Größe vor dem Lesen prüfen und beim Lesen begrenzen.
			if ( $total > self::MAX_BYTES ) {
				$zip->close();
				return new WP_Error( 'npvc_source_size', __( 'Die Dateien im Archiv sind zusammen zu groß (max. 5 MB).', 'nextpress-vibe-coder' ), array( 'status' => 413 ) );
			}
			$data = $size > 0 ? $zip->getFromIndex( $i, $size ) : '';
			if ( false === $data || strlen( $data ) !== $size ) {
				$zip->close();
				return new WP_Error( 'npvc_zip', __( 'Das ZIP-Archiv ist beschädigt.', 'nextpress-vibe-coder' ), array( 'status' => 400 ) );
			}
			$files[] = array(
				'path' => $name,
				'data' => $data,
			);
		}
		$zip->close();
		return $files;
	}

	/* ------------------------------------------------------------------ */
	/* Komponenten-Pakete (Vertrag: docs/vibe-coder/COMPONENT-PACKAGE-SPEC.md) */
	/* ------------------------------------------------------------------ */

	const MANIFEST_FILE = 'component.manifest.json';

	/** Enthält der Upload ein Komponenten-Paket (mindestens ein component.manifest.json)? */
	public static function is_package( array $files ): bool {
		foreach ( $files as $file ) {
			if ( self::MANIFEST_FILE === wp_basename( (string) $file['path'] ) ) {
				return true;
			}
		}
		return false;
	}

	/**
	 * Paket-Prüfung statt AI-Analyse: bei component.manifest.json und bei eigenem Editor-Code
	 * (block.json), der nur als Paket möglich ist. So bekommt auch ein Archiv ohne Manifest die
	 * vollständige Fehlerliste.
	 */
	public static function needs_package_check( array $files ): bool {
		return self::is_package( $files ) || self::has_block_json( $files );
	}

	/** Enthält der Upload eigenen Gutenberg-Code (block.json)? */
	private static function has_block_json( array $files ): bool {
		foreach ( $files as $file ) {
			if ( 'block.json' === wp_basename( (string) $file['path'] ) ) {
				return true;
			}
		}
		return false;
	}

	/** Problem des Builders als lesbare Zeile: "datei:zeile [regel] meldung". */
	public static function problem_line( array $problem ): string {
		$where = (string) ( $problem['file'] ?? '' );
		if ( '' !== $where && ! empty( $problem['line'] ) ) {
			$where .= ':' . (int) $problem['line'];
		}
		return trim( ( '' !== $where ? $where . ' ' : '' ) . '[' . (string) ( $problem['rule'] ?? '' ) . '] ' . (string) ( $problem['message'] ?? '' ) );
	}

	/**
	 * Paket hochladen: gegen den Vertrag prüfen (gleicher Code wie npm run vibe:validate). Bei Fehlern
	 * wird nichts gespeichert und nichts vorgeschlagen; sonst je Komponente eine Changeset-Operation.
	 *
	 * @param array{name:string,files:array} $upload Ergebnis von read_upload().
	 * @return array|WP_Error
	 */
	public static function upload_package( int $conversation_id, int $user_id, array $upload ) {
		if ( ! NPVC_Builder_Client::configured() ) {
			return new WP_Error( 'npvc_builder_not_configured', __( 'Der Build-Dienst (vibe-builder) ist nicht eingerichtet.', 'nextpress-vibe-coder' ), array( 'status' => 503 ) );
		}
		$files = array_map(
			static fn( $f ) => array(
				'path'    => (string) $f['path'],
				'content' => base64_encode( $f['data'] ), // phpcs:ignore WordPress.PHP.DiscouragedPHPFunctions
			),
			$upload['files']
		);
		$response = NPVC_Builder_Client::request(
			'POST',
			'/package/validate',
			array(
				'files'    => $files,
				'packages' => self::packages_for_builder(),
			),
			180
		);
		if ( is_wp_error( $response ) ) {
			return $response;
		}
		$body = (array) $response['body'];
		if ( 422 === $response['status'] ) {
			$body = array(
				'ok'       => false,
				'problems' => array(
					array(
						'file'     => '',
						'line'     => 0,
						'rule'     => 'package-files',
						'severity' => 'error',
						'message'  => (string) ( $body['message'] ?? __( 'Die Dateien des Pakets sind ungültig.', 'nextpress-vibe-coder' ) ),
					),
				),
			);
		} elseif ( 200 !== $response['status'] ) {
			return new WP_Error( 'npvc_builder_error', __( 'Der Build-Dienst konnte das Paket nicht prüfen.', 'nextpress-vibe-coder' ), array( 'status' => 502 ) );
		}
		$problems = array_values( array_filter( (array) ( $body['problems'] ?? array() ), 'is_array' ) );
		$errors   = array_values( array_filter( $problems, static fn( $p ) => 'error' === ( $p['severity'] ?? '' ) ) );
		$package  = array(
			'name'     => (string) $upload['name'],
			'ok'       => ! empty( $body['ok'] ) && ! $errors,
			'variant'  => $body['variant'] ?? null,
			'problems' => array_slice( $problems, 0, 100 ),
		);
		if ( ! $package['ok'] ) {
			NPVC_Runs::add_message( $conversation_id, null, 'system_note', array( array( 'type' => 'package_check' ) + $package ) );
			return new WP_Error(
				'npvc_package_invalid',
				/* translators: %d: Anzahl Fehler */
				sprintf( _n( 'Das Paket erfüllt den Vertrag nicht (%d Fehler). Es wurde nichts übernommen.', 'Das Paket erfüllt den Vertrag nicht (%d Fehler). Es wurde nichts übernommen.', count( $errors ), 'nextpress-vibe-coder' ), count( $errors ) ),
				array(
					'status'   => 422,
					'problems' => $package['problems'],
				)
			);
		}
		$components = array_values( array_filter( (array) ( $body['components'] ?? array() ), 'is_array' ) );
		foreach ( $components as $component ) {
			if ( in_array( $component['variant'] ?? '', array( 'B', 'C' ), true ) && ! user_can( $user_id, 'unfiltered_html' ) ) {
				return new WP_Error( 'npvc_custom_block_forbidden', __( 'Pakete mit eigenem Gutenberg-Code (Variante B oder C) dürfen nur Administratoren hochladen (Recht unfiltered_html): Der Code läuft im WP-Admin aller Redakteure.', 'nextpress-vibe-coder' ), array( 'status' => 403 ) );
			}
		}
		$source_id = self::store_source( $user_id, $conversation_id, 'upload', $upload['name'], $upload['files'] );
		if ( is_wp_error( $source_id ) ) {
			return $source_id;
		}
		$existing  = self::existing_slugs();
		$changeset = NPVC_Changesets::open_or_create( $conversation_id, $user_id, 'code' );
		foreach ( $components as $component ) {
			$slug     = (string) $component['slug'];
			$manifest = (array) $component['manifest'];
			self::drop_slug_ops( (int) $changeset['id'], $slug );
			NPVC_Changesets::insert_op(
				(int) $changeset['id'],
				in_array( $slug, $existing['uploaded'], true ) ? 'component.update' : 'component.add',
				'component',
				$source_id,
				array(),
				array(
					'slug'        => $slug,
					'sourceId'    => $source_id,
					'manifest'    => $manifest,
					'package'     => true,
					'variant'     => (string) $component['variant'],
					'srcPrefix'   => (string) $component['srcPrefix'],
					'editorOnly'  => ! empty( $component['editorOnly'] ),
					'displayName' => (string) ( $manifest['displayName'] ?? $slug ),
					'blockName'   => (string) ( $manifest['blockName'] ?? '' ),
					'fields'      => array_map( static fn( $f ) => ( $f['label'] ?? $f['key'] ) . ' (' . $f['type'] . ')', (array) ( $manifest['fields'] ?? array() ) ),
					'files'       => array_map( 'strval', (array) ( $component['files'] ?? array() ) ),
					'customBlock' => ! empty( $manifest['block'] ),
				)
			);
		}
		$package['changesetId'] = (int) $changeset['id'];
		$package['components']  = array_map(
			static fn( $c ) => array(
				'slug'    => (string) $c['slug'],
				'variant' => (string) $c['variant'],
				'update'  => ! empty( $c['update'] ),
			),
			$components
		);
		NPVC_Runs::add_message( $conversation_id, null, 'system_note', array( array( 'type' => 'package_check' ) + $package, array( 'type' => 'changeset_ref', 'changesetId' => (int) $changeset['id'] ) ) );
		return array(
			'sourceId' => $source_id,
			'name'     => $upload['name'],
			'files'    => array_map( static fn( $f ) => $f['path'], $upload['files'] ),
			'package'  => $package,
		);
	}

	/** Systemstand für den lokalen Validator (npm run vibe:validate --snapshot). Keine Zugangsdaten, keine Inhalte. @return array|WP_Error */
	public static function snapshot() {
		$response = NPVC_Builder_Client::request( 'POST', '/snapshot', array(), 30 );
		if ( is_wp_error( $response ) ) {
			return $response;
		}
		if ( 200 !== $response['status'] ) {
			return new WP_Error( 'npvc_builder_error', __( 'Der Build-Dienst konnte den Systemstand nicht liefern.', 'nextpress-vibe-coder' ), array( 'status' => 502 ) );
		}
		$body                     = (array) $response['body'];
		$body['createdAt']        = gmdate( 'c' );
		$body['approvedPackages'] = self::packages_for_builder();
		return $body;
	}

	/** Quelle vom Builder analysieren lassen und das Ergebnis speichern. @return array|WP_Error */
	public static function analyze( array $source, ?string $entry = null ) {
		$payload = array(
			'files'    => $source['files'],
			'packages' => self::packages_for_builder(),
		);
		if ( $entry ) {
			$payload['entry'] = $entry;
		}
		$response = NPVC_Builder_Client::request( 'POST', '/analyze', $payload, 60 );
		if ( is_wp_error( $response ) ) {
			return $response;
		}
		if ( 200 !== $response['status'] ) {
			return new WP_Error( 'npvc_source_invalid', (string) ( $response['body']['message'] ?? __( 'Die Dateien konnten nicht gelesen werden.', 'nextpress-vibe-coder' ) ), array( 'status' => 400 ) );
		}
		global $wpdb;
		$wpdb->update( NPVC_Db::table( 'component_sources' ), array( 'analysis' => (string) wp_json_encode( $response['body'] ) ), array( 'id' => (int) $source['id'] ) );
		return $response['body'];
	}

	/** Kurzfassung einer Analyse für UI und Modell. */
	public static function analysis_brief( array $analysis ): array {
		$result = (array) ( $analysis['analysis'] ?? array() );
		$entry  = $result['entry'] ?? null;
		return array(
			'ok'         => (bool) ( $result['ok'] ?? false ),
			'component'  => $entry ? $entry['name'] . ' (' . $entry['file'] . ')' : null,
			'props'      => $entry ? array_map(
				static fn( $p ) => array(
					'name'     => $p['name'],
					'type'     => $p['type'],
					'optional' => (bool) $p['optional'],
					'field'    => $p['field']['type'] ?? null,
				),
				(array) $entry['props']
			) : array(),
			'problems'   => array_map( static fn( $v ) => trim( ( $v['file'] ? $v['file'] . ( $v['line'] ? ':' . $v['line'] : '' ) . ': ' : '' ) . $v['message'] ), (array) ( $result['violations'] ?? array() ) ),
			'notes'      => (array) ( $result['notes'] ?? array() ),
			'candidates' => array_map( static fn( $c ) => $c['name'] . ' (' . $c['file'] . ')', (array) ( $result['candidates'] ?? array() ) ),
			'files'      => array_map( static fn( $f ) => $f['path'], (array) ( $analysis['files'] ?? array() ) ),
			'ignored'    => (array) ( $analysis['ignored'] ?? array() ),
			'blocks'     => array_map(
				static fn( $b ) => array(
					'dir'    => $b['dir'],
					'root'   => $b['root'],
					'name'   => $b['name'],
					'title'  => $b['title'],
					'parent' => $b['parent'],
				),
				(array) ( $result['editorBlocks'] ?? array() )
			),
		);
	}

	/**
	 * Eigener Gutenberg-Code läuft im WP-Admin im Browser aller Redakteure. Wie in WordPress üblich
	 * nur für User mit unfiltered_html (Administratoren) und nur aus einem Upload, nie aus Code,
	 * den die AI geschrieben hat (Prompt-Injection). Und nur als Paket nach Vertrag: Die AI entwirft
	 * Manifeste nur mit generiertem Editor.
	 *
	 * @return true|WP_Error
	 */
	public static function check_custom_block( array $manifest, ?array $source, int $user_id, bool $package = false ) {
		if ( empty( $manifest['block'] ) ) {
			return true;
		}
		if ( ! $package ) {
			return new WP_Error( 'npvc_custom_block_package', __( 'Eigener Gutenberg-Block-Code geht nur als Komponenten-Paket nach Vertrag (component.manifest.json mit "block" im Archiv, siehe COMPONENT-PACKAGE-SPEC.md). Ohne Paket erzeugt das System den Editor aus dem Manifest.', 'nextpress-vibe-coder' ), array( 'status' => 400 ) );
		}
		if ( ! $source || 'upload' !== ( $source['kind'] ?? '' ) ) {
			return new WP_Error( 'npvc_custom_block_source', __( 'Eigener Gutenberg-Block-Code ist nur aus einem Upload erlaubt, nicht aus von der AI geschriebenem Code.', 'nextpress-vibe-coder' ), array( 'status' => 403 ) );
		}
		if ( ! user_can( $user_id, 'unfiltered_html' ) ) {
			return new WP_Error( 'npvc_custom_block_forbidden', __( 'Eigenen Gutenberg-Block-Code dürfen nur Administratoren übernehmen (Recht unfiltered_html): Der Code läuft im WP-Admin aller Redakteure.', 'nextpress-vibe-coder' ), array( 'status' => 403 ) );
		}
		return true;
	}

	/* ------------------------------------------------------------------ */
	/* Abilities                                                           */
	/* ------------------------------------------------------------------ */

	public static function can_use(): bool {
		return current_user_can( NPVC_Roles::CAP_COMPONENTS );
	}

	private static function run_context() {
		$ctx = NPVC_Run_Token::context();
		return $ctx ? $ctx : new WP_Error( 'npvc_no_run', 'Component tools are only available inside a Vibe-Coder chat run.' );
	}

	/** Code der Quelle für das Modell (nur Textdateien, begrenzt). */
	private static function source_code( array $source, int $limit = 30000 ): array {
		$out  = array();
		$used = 0;
		foreach ( $source['files'] as $file ) {
			if ( ! preg_match( '/\.(tsx|ts|jsx|js|css)$/i', $file['path'] ) ) {
				continue;
			}
			$text = (string) base64_decode( (string) $file['content'] ); // phpcs:ignore WordPress.PHP.DiscouragedPHPFunctions
			if ( $used + strlen( $text ) > $limit ) {
				$out[] = array( 'path' => $file['path'], 'content' => '(omitted: too long)' );
				continue;
			}
			$used += strlen( $text );
			$out[] = array( 'path' => $file['path'], 'content' => $text );
		}
		return $out;
	}

	/**
	 * Fehlende Dateien aus der Analyse: Import, wo er gebraucht wird, und Dateien im Paket mit
	 * gleichem Namen (vermutlich falscher Pfad). Teil der Fehlerliste.
	 */
	public static function missing_files( array $analysis, array $source ): array {
		$paths = array_map( static fn( $f ) => (string) $f['path'], $source['files'] );
		$out   = array();
		foreach ( (array) ( $analysis['analysis']['violations'] ?? array() ) as $v ) {
			$rule = (string) ( $v['rule'] ?? '' );
			if ( ! in_array( $rule, array( 'import-missing', 'editor-import-missing', 'import' ), true ) || ! preg_match( '/"([^"]+)"/', (string) $v['message'], $m ) ) {
				continue;
			}
			$specifier = $m[1];
			if ( 'import' === $rule && ! str_starts_with( $specifier, '@/' ) ) {
				continue; // nicht freigegebenes npm-Paket: kein fehlende Datei
			}
			$name       = strtolower( (string) preg_replace( '/\.(tsx?|jsx?|s?css|json)$/i', '', basename( $specifier ) ) );
			$candidates = array_values(
				array_filter(
					$paths,
					static fn( $p ) => strtolower( (string) preg_replace( '/\.(tsx?|jsx?|s?css|json|d\.ts)$/i', '', basename( $p ) ) ) === $name
				)
			);
			$key = $specifier . '|' . $v['file'];
			$out[ $key ] = array(
				'import'     => $specifier,
				'neededBy'   => $v['file'] . ( ! empty( $v['line'] ) ? ':' . $v['line'] : '' ),
				'kind'       => 'import' === $rule ? 'alias not allowed' : 'file missing',
				'candidates' => array_slice( $candidates, 0, 5 ),
			);
		}
		return array_values( $out );
	}

	public static function ability_analyze( $input = null ) {
		$ctx = self::run_context();
		if ( is_wp_error( $ctx ) ) {
			return $ctx;
		}
		$source = self::own_source( (int) ( $input['source_id'] ?? 0 ), $ctx['conv'] );
		if ( is_wp_error( $source ) ) {
			return $source;
		}
		$analysis = self::analyze( $source, isset( $input['entry'] ) ? (string) $input['entry'] : null );
		if ( is_wp_error( $analysis ) ) {
			return $analysis;
		}
		return array(
			'source_id'      => (int) $source['id'],
			'analysis'       => self::analysis_brief( $analysis ),
			'draftManifest'  => $analysis['draftManifest'] ?? null,
			'draftManifests' => ! empty( $analysis['draftManifests'] ) ? $analysis['draftManifests'] : null,
			'missing'        => self::missing_files( $analysis, $source ),
			'existing'       => self::existing_slugs(),
			'code'           => ! empty( $input['include_code'] ) ? self::source_code( $source ) : null,
			'next'           => ! ( $analysis['analysis']['ok'] ?? false )
				? ( ! empty( $analysis['draftManifests'] )
					? 'The upload contains its own Gutenberg block code (folders with block.json). Do not rewrite it with component-write; tell the user exactly which files or imports to fix and to upload the archive again.'
					: 'Fix the problems: write corrected code with component-write (allowed packages: ' . implode( ', ', (array) ( $analysis['allowedPackages'] ?? array() ) ) . '), or tell the user what to change.' )
				: ( ! empty( $analysis['draftManifests'] )
					? 'The upload contains its own Gutenberg block code: propose all blocks from draftManifests together in one component-propose call (manifests, same source_id), parent and child. Keep block, blockName, cpt.slug, token.name and the field keys (they are used by the block code). Fill displayName, description, whenToUse, field labels/types and the parent\'s render.props (map fields and children to the props of the Next component). Only administrators may apply it.'
					: 'Review draftManifest (displayName, description, whenToUse in the user\'s language; field labels), then call component-propose with source_id and the manifest.' ),
		);
	}

	public static function ability_write( $input = null ) {
		$ctx = self::run_context();
		if ( is_wp_error( $ctx ) ) {
			return $ctx;
		}
		$files = array();
		foreach ( (array) ( $input['files'] ?? array() ) as $file ) {
			$files[] = array(
				'path' => (string) ( $file['path'] ?? '' ),
				'data' => (string) ( $file['content'] ?? '' ),
			);
		}
		$id = self::store_source( $ctx['uid'], $ctx['conv'], 'ai', (string) ( $input['name'] ?? 'AI-Komponente' ), $files );
		if ( is_wp_error( $id ) ) {
			return $id;
		}
		return self::ability_analyze( array( 'source_id' => $id ) );
	}

	/** Slugs vorhandener Komponenten: mitgelieferte (nicht überschreibbar) und hochgeladene (Update möglich). */
	public static function existing_slugs(): array {
		$out = array(
			'builtin'  => array(),
			'uploaded' => array(),
		);
		if ( class_exists( 'NextPress_Component_Registry' ) ) {
			foreach ( NextPress_Component_Registry::instance()->all() as $component ) {
				$out[ empty( $component['__release'] ) ? 'builtin' : 'uploaded' ][] = $component['slug'];
			}
		}
		return $out;
	}

	public static function ability_propose( $input = null ) {
		$ctx = self::run_context();
		if ( is_wp_error( $ctx ) ) {
			return $ctx;
		}
		$source = self::own_source( (int) ( $input['source_id'] ?? 0 ), $ctx['conv'] );
		if ( is_wp_error( $source ) ) {
			return $source;
		}
		// Mehrere Blöcke einer Quelle (Eltern + Kind) kommen zusammen als manifests und werden zusammen geprüft.
		if ( isset( $input['manifests'] ) && is_array( $input['manifests'] ) && array() !== $input['manifests'] ) {
			$manifests = array_values( array_filter( $input['manifests'], 'is_array' ) );
		} else {
			$single    = $input['manifest'] ?? ( $source['analysis']['draftManifest'] ?? null );
			$manifests = is_array( $single ) ? array( $single ) : array();
		}
		if ( array() === $manifests || count( $manifests ) > 10 ) {
			return new WP_Error( 'npvc_manifest', 'manifest missing: call component-analyze first and pass its draftManifest (edited) as manifest, or all draftManifests (edited) as manifests.', array( 'status' => 400 ) );
		}
		$existing = self::existing_slugs();
		$slugs    = array();
		foreach ( $manifests as $manifest ) {
			$slug = (string) ( $manifest['slug'] ?? '' );
			if ( ! preg_match( '/^[a-z][a-z0-9]*(-[a-z0-9]+)*$/', $slug ) || strlen( $slug ) > 40 ) {
				return new WP_Error( 'npvc_manifest', 'manifest.slug must be kebab-case (a-z, 0-9, -), max. 40 characters.', array( 'status' => 400 ) );
			}
			if ( in_array( $slug, $slugs, true ) ) {
				return new WP_Error( 'npvc_manifest', sprintf( 'Slug "%s" appears twice in manifests.', $slug ), array( 'status' => 400 ) );
			}
			$slugs[] = $slug;
			$custom  = self::check_custom_block( $manifest, $source, $ctx['uid'] );
			if ( is_wp_error( $custom ) ) {
				return $custom;
			}
			if ( in_array( $slug, $existing['builtin'], true ) ) {
				return new WP_Error( 'npvc_manifest', sprintf( 'Slug "%1$s" belongs to a built-in component and cannot be replaced. Choose another slug (and matching blockName, cpt.slug, token.name). Taken: %2$s', $slug, implode( ', ', array_merge( $existing['builtin'], $existing['uploaded'] ) ) ), array( 'status' => 409 ) );
			}
		}
		// Begleiter: die anderen Manifeste dieses Aufrufs und schon vorgeschlagene Komponenten im offenen Changeset.
		$companions = array();
		$open       = NPVC_Changesets::open_for( $ctx['conv'], 'code' );
		foreach ( $open ? NPVC_Changesets::ops( (int) $open['id'] ) : array() as $op ) {
			$after = (array) $op['after_state'];
			if ( ! in_array( $op['op'], array( 'component.add', 'component.update' ), true ) || in_array( (string) ( $after['slug'] ?? '' ), $slugs, true ) ) {
				continue;
			}
			$other = self::source( (int) ( $after['sourceId'] ?? 0 ) );
			if ( $other ) {
				$companions[ (string) $after['slug'] ] = array( 'slug' => (string) $after['slug'], 'manifest' => (array) $after['manifest'], 'files' => $other['files'] );
			}
		}
		foreach ( $manifests as $manifest ) {
			$companions[ (string) $manifest['slug'] ] = array( 'slug' => (string) $manifest['slug'], 'manifest' => $manifest, 'files' => $source['files'] );
		}
		$entries = array();
		foreach ( $manifests as $manifest ) {
			$slug     = (string) $manifest['slug'];
			$response = NPVC_Builder_Client::request(
				'POST',
				'/validate',
				array(
					'slug'       => $slug,
					'manifest'   => $manifest,
					'files'      => $source['files'],
					'packages'   => self::packages_for_builder(),
					'companions' => array_values( array_filter( $companions, static fn( $c ) => $c['slug'] !== $slug ) ),
				),
				90
			);
			if ( is_wp_error( $response ) ) {
				return $response;
			}
			$body = $response['body'];
			if ( 200 !== $response['status'] || empty( $body['ok'] ) ) {
				$errors = array_slice( (array) ( $body['errors'] ?? array( $body['message'] ?? 'validation failed' ) ), 0, 15 );
				$hint   = count( $manifests ) > 1 ? sprintf( 'Nothing was proposed (problem in "%s"). ', $slug ) : 'The component was not proposed. ';
				$hint  .= ( ! empty( $manifest['parent'] ) || ! empty( $manifest['children'] ) ) && 1 === count( $manifests ) ? 'Parent and child blocks of one source must be proposed together in one call (manifests). ' : '';
				return new WP_Error( 'npvc_manifest_invalid', $hint . "Fix these problems and call component-propose again:\n- " . implode( "\n- ", array_map( 'strval', $errors ) ), array( 'status' => 400 ) );
			}
			$entries[ $slug ] = (array) ( $body['registryEntry'] ?? array() );
		}
		$changeset = NPVC_Changesets::open_or_create( $ctx['conv'], $ctx['uid'], 'code' );
		foreach ( $manifests as $manifest ) {
			$slug   = (string) $manifest['slug'];
			$update = in_array( $slug, $existing['uploaded'], true );
			$entry  = $entries[ $slug ];
			// Je Slug eine Operation; mehrere Blöcke dürfen dieselbe Quelle haben (target_id = Quelle).
			self::drop_slug_ops( (int) $changeset['id'], $slug );
			NPVC_Changesets::insert_op(
				(int) $changeset['id'],
				$update ? 'component.update' : 'component.add',
				'component',
				(int) $source['id'],
				array(),
				array(
					'slug'        => $slug,
					'sourceId'    => (int) $source['id'],
					'manifest'    => $manifest,
					'displayName' => (string) ( $entry['displayName'] ?? $manifest['displayName'] ?? $slug ),
					'blockName'   => (string) ( $entry['blockName'] ?? '' ),
					'fields'      => array_map( static fn( $f ) => ( $f['label'] ?? $f['key'] ) . ' (' . $f['type'] . ')', (array) ( $entry['fields'] ?? array() ) ),
					'files'       => array_map( static fn( $f ) => $f['path'], $source['files'] ),
					'customBlock' => ! empty( $manifest['block'] ),
				)
			);
		}
		return array(
			'changeset' => self::summary( NPVC_Changesets::get( (int) $changeset['id'] ) ),
			'note'      => 'Proposed. The user must click "Übernehmen" to build it (takes a few minutes). The new block can only be placed on pages after the build succeeded; tell the user that.',
		);
	}

	public static function ability_remove( $input = null ) {
		$ctx = self::run_context();
		if ( is_wp_error( $ctx ) ) {
			return $ctx;
		}
		$summary = self::propose_removal( $ctx['conv'], $ctx['uid'], (string) ( $input['slug'] ?? '' ) );
		if ( is_wp_error( $summary ) ) {
			return $summary;
		}
		return array(
			'changeset' => $summary,
			'note'      => 'Removal proposed. The user must click "Übernehmen"; that rebuilds the site without the component (takes a few minutes). It can be undone afterwards.',
		);
	}

	/** Hochgeladene Komponenten aus dem aktiven Release: slug => Registry-Eintrag. */
	public static function uploaded_components(): array {
		$out = array();
		if ( class_exists( 'NextPress_Component_Registry' ) ) {
			foreach ( NextPress_Component_Registry::instance()->all() as $component ) {
				if ( ! empty( $component['__release'] ) ) {
					$out[ (string) $component['slug'] ] = $component;
				}
			}
		}
		return $out;
	}

	/**
	 * Inhalte, die einen Block verwenden (alle Status außer Papierkorb/Revisionen, also auch Entwürfe aus Changesets).
	 *
	 * @return array<int, array{id:int,title:string,status:string,type:string}>
	 */
	public static function component_usage( string $block_name ): array {
		global $wpdb;
		if ( '' === $block_name ) {
			return array();
		}
		$ids = (array) $wpdb->get_col( // phpcs:ignore
			$wpdb->prepare(
				"SELECT ID FROM {$wpdb->posts} WHERE post_type <> 'revision' AND post_status NOT IN ('trash','auto-draft','inherit') AND post_content LIKE %s ORDER BY ID LIMIT 100",
				'%' . $wpdb->esc_like( '<!-- wp:' . $block_name ) . '%'
			)
		);
		$out = array();
		foreach ( $ids as $id ) {
			$post = get_post( (int) $id );
			if ( $post && has_block( $block_name, $post ) ) {
				$out[] = array(
					'id'     => (int) $post->ID,
					'title'  => '' !== $post->post_title ? $post->post_title : '#' . $post->ID,
					'status' => (string) $post->post_status,
					'type'   => (string) $post->post_type,
				);
			}
		}
		return $out;
	}

	/** Prüft, ob eine Komponente entfernt werden darf. @return array|WP_Error Registry-Eintrag. */
	public static function check_removal( string $slug ) {
		$uploaded = self::uploaded_components();
		if ( ! isset( $uploaded[ $slug ] ) ) {
			$existing = self::existing_slugs();
			if ( in_array( $slug, $existing['builtin'], true ) ) {
				/* translators: %s: Slug */
				return new WP_Error( 'npvc_component_builtin', sprintf( __( '„%s“ ist eine mitgelieferte Komponente und kann nicht entfernt werden.', 'nextpress-vibe-coder' ), $slug ), array( 'status' => 409 ) );
			}
			/* translators: 1: Slug, 2: Liste der hochgeladenen Komponenten */
			return new WP_Error( 'npvc_component_unknown', sprintf( __( 'Es gibt keine hochgeladene Komponente „%1$s“. Hochgeladen: %2$s', 'nextpress-vibe-coder' ), $slug, $uploaded ? implode( ', ', array_keys( $uploaded ) ) : '–' ), array( 'status' => 404 ) );
		}
		$usage = self::component_usage( (string) $uploaded[ $slug ]['blockName'] );
		if ( $usage ) {
			$list = implode( ', ', array_map( static fn( $u ) => sprintf( '„%s“ (ID %d, %s)', $u['title'], $u['id'], $u['status'] ), array_slice( $usage, 0, 10 ) ) );
			/* translators: 1: Name der Komponente, 2: Liste der Seiten */
			return new WP_Error( 'npvc_component_in_use', sprintf( __( 'Die Komponente „%1$s“ wird noch verwendet und kann erst entfernt werden, wenn der Block von diesen Inhalten entfernt ist: %2$s', 'nextpress-vibe-coder' ), (string) ( $uploaded[ $slug ]['displayName'] ?? $slug ), $list ), array( 'status' => 409, 'usage' => $usage ) );
		}
		return $uploaded[ $slug ];
	}

	/** Entfernen als Operation in den offenen Code-Changeset legen. @return array|WP_Error Zusammenfassung. */
	public static function propose_removal( int $conversation_id, int $user_id, string $slug ) {
		$entry = self::check_removal( $slug );
		if ( is_wp_error( $entry ) ) {
			return $entry;
		}
		$changeset = NPVC_Changesets::open_or_create( $conversation_id, $user_id, 'code' );
		$target    = self::removal_target( $slug );
		self::drop_slug_ops( (int) $changeset['id'], $slug );
		NPVC_Changesets::save_op(
			(int) $changeset['id'],
			'component.remove',
			'component',
			$target,
			array(),
			array(
				'slug'        => $slug,
				'displayName' => (string) ( $entry['displayName'] ?? $slug ),
				'blockName'   => (string) ( $entry['blockName'] ?? '' ),
			)
		);
		return self::summary( NPVC_Changesets::get( (int) $changeset['id'] ) );
	}

	/** Stabile Ziel-ID einer Entfernen-Operation (je Slug eine eigene, Quellen-IDs sind deutlich kleiner). */
	private static function removal_target( string $slug ): int {
		return 1000000000 + ( crc32( $slug ) % 1000000000 );
	}

	/* ------------------------------------------------------------------ */
	/* Freigegebene npm-Pakete                                             */
	/* ------------------------------------------------------------------ */

	/** @return array<int, array{name:string,version:string,info?:array,approvedBy?:int,approvedAt?:string}> */
	public static function packages(): array {
		$list = get_option( self::PACKAGES_OPTION, array() );
		return is_array( $list ) ? array_values( array_filter( $list, static fn( $p ) => is_array( $p ) && isset( $p['name'], $p['version'] ) ) ) : array();
	}

	public static function packages_for_builder(): array {
		return array_map(
			static fn( $p ) => array(
				'name'    => (string) $p['name'],
				'version' => (string) $p['version'],
			),
			self::packages()
		);
	}

	/** Paket freigeben (prüft Format und Registry über den Builder). @return array|WP_Error Paket-Info. */
	public static function approve_package( string $name, string $version, int $user_id ) {
		$name    = strtolower( trim( $name ) );
		$version = trim( $version );
		if ( '' === $name || strlen( $name ) > 214 || ! preg_match( self::PACKAGE_NAME_RE, $name ) ) {
			return new WP_Error( 'npvc_package_name', __( 'Ungültiger Paketname.', 'nextpress-vibe-coder' ), array( 'status' => 400 ) );
		}
		if ( ! preg_match( self::PACKAGE_VER_RE, $version ) ) {
			return new WP_Error( 'npvc_package_version', __( 'Bitte eine exakte Version angeben (z. B. 4.1.0), keinen Bereich wie ^4.1.0 und kein „latest“.', 'nextpress-vibe-coder' ), array( 'status' => 400 ) );
		}
		$response = NPVC_Builder_Client::request(
			'POST',
			'/packages/check',
			array(
				'name'    => $name,
				'version' => $version,
			),
			45
		);
		if ( is_wp_error( $response ) ) {
			return $response;
		}
		$body = (array) $response['body'];
		if ( 200 !== $response['status'] || empty( $body['ok'] ) ) {
			return new WP_Error( 'npvc_package_check', (string) ( $body['error'] ?? __( 'Das Paket konnte nicht geprüft werden.', 'nextpress-vibe-coder' ) ), array( 'status' => 400 ) );
		}
		$info     = (array) $body['info'];
		$approved = array_column( self::packages(), 'name' );
		$missing  = array_values( array_diff( (array) ( $info['missingPeers'] ?? array() ), $approved ) );
		if ( $missing ) {
			/* translators: 1: Paket, 2: Liste der Peer-Abhängigkeiten */
			return new WP_Error( 'npvc_package_peers', sprintf( __( '%1$s braucht zusätzlich diese Pakete, die Next.js nicht mitbringt: %2$s. Bitte zuerst diese freigeben.', 'nextpress-vibe-coder' ), $name, implode( ', ', $missing ) ), array( 'status' => 409 ) );
		}
		$list = array_values( array_filter( self::packages(), static fn( $p ) => $p['name'] !== $name ) );
		$list[] = array(
			'name'       => $name,
			'version'    => $version,
			'info'       => array_intersect_key( $info, array_flip( array( 'license', 'deprecated', 'dependencies', 'unpackedSize' ) ) ),
			'approvedBy' => $user_id,
			'approvedAt' => NPVC_Db::now(),
		);
		usort( $list, static fn( $a, $b ) => strcmp( $a['name'], $b['name'] ) );
		update_option( self::PACKAGES_OPTION, $list, false );
		return $info;
	}

	/** Freigabe entziehen; nicht, solange eine aktive Komponente das Paket importiert. @return true|WP_Error */
	public static function revoke_package( string $name ) {
		if ( ! in_array( $name, array_column( self::packages(), 'name' ), true ) ) {
			return new WP_Error( 'npvc_package_unknown', __( 'Dieses Paket ist nicht freigegeben.', 'nextpress-vibe-coder' ), array( 'status' => 404 ) );
		}
		$status = NPVC_Builder_Client::request( 'GET', '/status', null, 20 );
		if ( is_wp_error( $status ) || 200 !== $status['status'] ) {
			return new WP_Error( 'npvc_builder_unavailable', __( 'Der Build-Dienst ist nicht erreichbar; ohne ihn lässt sich nicht prüfen, ob eine Komponente das Paket verwendet.', 'nextpress-vibe-coder' ), array( 'status' => 503 ) );
		}
		$users = array();
		foreach ( (array) ( $status['body']['imports'] ?? array() ) as $slug => $imports ) {
			foreach ( (array) $imports as $import ) {
				if ( $import === $name || str_starts_with( (string) $import, $name . '/' ) ) {
					$users[] = (string) $slug;
					break;
				}
			}
		}
		if ( $users ) {
			/* translators: 1: Paket, 2: Komponenten */
			return new WP_Error( 'npvc_package_in_use', sprintf( __( '%1$s wird noch von diesen Komponenten verwendet: %2$s. Erst die Komponenten entfernen.', 'nextpress-vibe-coder' ), $name, implode( ', ', $users ) ), array( 'status' => 409 ) );
		}
		update_option( self::PACKAGES_OPTION, array_values( array_filter( self::packages(), static fn( $p ) => $p['name'] !== $name ) ), false );
		return true;
	}

	/** Pro Slug nur eine Operation im Changeset (neuester Vorschlag gewinnt). */
	private static function drop_slug_ops( int $changeset_id, string $slug ): void {
		global $wpdb;
		foreach ( NPVC_Changesets::ops( $changeset_id ) as $op ) {
			if ( 0 === strpos( (string) $op['op'], 'component.' ) && ( $op['after_state']['slug'] ?? '' ) === $slug ) {
				$wpdb->delete( NPVC_Db::table( 'changeset_ops' ), array( 'id' => (int) $op['id'] ) );
			}
		}
	}

	public static function ability_build_status() {
		$ctx = self::run_context();
		if ( is_wp_error( $ctx ) ) {
			return $ctx;
		}
		self::expire_jobs();
		global $wpdb;
		$rows = (array) $wpdb->get_results( // phpcs:ignore
			$wpdb->prepare( 'SELECT j.* FROM ' . NPVC_Db::table( 'build_jobs' ) . ' j JOIN ' . NPVC_Db::table( 'changesets' ) . ' c ON c.id = j.changeset_id WHERE c.conversation_id = %d ORDER BY j.id DESC LIMIT 5', $ctx['conv'] ), // phpcs:ignore
			ARRAY_A
		);
		return array(
			'jobs'       => array_map( array( __CLASS__, 'job_brief' ), $rows ),
			'components' => self::existing_slugs(),
		);
	}

	/* ------------------------------------------------------------------ */
	/* Changeset (Art "code")                                              */
	/* ------------------------------------------------------------------ */

	public static function summary( ?array $changeset ): ?array {
		if ( ! $changeset ) {
			return null;
		}
		$items = array();
		foreach ( NPVC_Changesets::ops( (int) $changeset['id'] ) as $op ) {
			$after   = $op['after_state'];
			$details = array();
			if ( 'component.remove' === $op['op'] ) {
				$items[] = array(
					'op'      => $op['op'],
					'status'  => $op['status'],
					/* translators: 1: Name der Komponente, 2: Block-Name */
					'title'   => sprintf( __( 'Komponente „%1$s“ entfernen (%2$s)', 'nextpress-vibe-coder' ), (string) ( $after['displayName'] ?? '' ), (string) ( $after['blockName'] ?? '' ) ),
					'details' => array( __( 'Der Block steht danach im Editor nicht mehr zur Verfügung. Gespeicherte Block-Daten bleiben erhalten.', 'nextpress-vibe-coder' ) ),
				);
				continue;
			}
			if ( $after['fields'] ?? null ) {
				/* translators: %s: Liste der Felder */
				$details[] = sprintf( __( 'Felder: %s', 'nextpress-vibe-coder' ), implode( ', ', $after['fields'] ) );
			}
			/* translators: %s: Liste der Dateien */
			$details[] = sprintf( __( 'Dateien: %s', 'nextpress-vibe-coder' ), implode( ', ', array_slice( (array) ( $after['files'] ?? array() ), 0, 8 ) ) );
			if ( ! empty( $after['package'] ) ) {
				$details[] = 'B' === ( $after['variant'] ?? '' )
					? __( 'Komponenten-Paket, Variante B: Der eigene Editor ersetzt den bisherigen Editor dieser Komponente. Darstellung in Next und gespeicherte Inhalte bleiben unverändert.', 'nextpress-vibe-coder' )
					/* translators: %s: Variante A oder C */
					: sprintf( __( 'Komponenten-Paket, Variante %s: vom Validator geprüft, wird ohne Änderungen übernommen.', 'nextpress-vibe-coder' ), (string) ( $after['variant'] ?? '' ) );
			}
			if ( ! empty( $after['customBlock'] ) || ! empty( $after['manifest']['block'] ) ) {
				$details[] = __( 'Enthält eigenen Gutenberg-Code: Er läuft im WP-Admin im Browser aller Redakteure. Nur Administratoren können das übernehmen.', 'nextpress-vibe-coder' );
			}
			$items[]   = array(
				'op'      => $op['op'],
				'status'  => $op['status'],
				'title'   => sprintf(
					/* translators: 1: Name der Komponente, 2: Block-Name */
					'component.update' === $op['op'] ? __( 'Komponente „%1$s“ aktualisieren (%2$s)', 'nextpress-vibe-coder' ) : __( 'Neue Komponente „%1$s“ (%2$s)', 'nextpress-vibe-coder' ),
					(string) ( $after['displayName'] ?? '' ),
					(string) ( $after['blockName'] ?? '' )
				),
				'details' => $details,
			);
		}
		if ( in_array( $changeset['status'], array( 'building', 'reverting' ), true ) ) {
			self::expire_jobs();
			$changeset = NPVC_Changesets::get( (int) $changeset['id'] ) ?? $changeset;
		}
		$job = self::latest_job( (int) $changeset['id'] );
		return array(
			'id'        => (int) $changeset['id'],
			'kind'      => 'code',
			'status'    => (string) $changeset['status'],
			'createdAt' => (string) $changeset['created_at'],
			'appliedAt' => $changeset['applied_at'],
			'error'     => $changeset['error_message'],
			'items'     => $items,
			'build'     => $job ? self::job_brief( $job ) : null,
		);
	}

	/** Übernehmen: Build-Job anlegen. @return array|WP_Error */
	public static function apply( array $changeset, int $user_id ) {
		if ( 'draft' !== $changeset['status'] && 'failed' !== $changeset['status'] ) {
			return new WP_Error( 'npvc_changeset_state', __( 'Diese Änderung kann nicht (mehr) übernommen werden.', 'nextpress-vibe-coder' ), array( 'status' => 409 ) );
		}
		if ( ! user_can( $user_id, NPVC_Roles::CAP_COMPONENTS ) ) {
			return new WP_Error( 'npvc_forbidden', __( 'Du darfst keine Komponenten veröffentlichen.', 'nextpress-vibe-coder' ), array( 'status' => 403 ) );
		}
		if ( ! NPVC_Builder_Client::configured() ) {
			return new WP_Error( 'npvc_builder_not_configured', __( 'Der Build-Dienst (vibe-builder) ist nicht eingerichtet.', 'nextpress-vibe-coder' ), array( 'status' => 503 ) );
		}
		$ops = NPVC_Changesets::ops( (int) $changeset['id'] );
		if ( ! $ops ) {
			return new WP_Error( 'npvc_changeset_empty', __( 'Die Änderung enthält keine Operationen.', 'nextpress-vibe-coder' ), array( 'status' => 409 ) );
		}
		if ( self::active_job() ) {
			return new WP_Error( 'npvc_build_busy', __( 'Es läuft bereits ein Build. Bitte warten, bis er fertig ist.', 'nextpress-vibe-coder' ), array( 'status' => 409 ) );
		}
		$user       = get_userdata( $user_id );
		$components = array();
		$remove     = array();
		foreach ( $ops as $op ) {
			if ( 'component.remove' === $op['op'] ) {
				// Erneut prüfen: der Block kann seit dem Vorschlag auf einer Seite gelandet sein.
				$check = self::check_removal( (string) $op['after_state']['slug'] );
				if ( is_wp_error( $check ) ) {
					return $check;
				}
				$remove[] = (string) $op['after_state']['slug'];
				continue;
			}
			$custom = self::check_custom_block( (array) $op['after_state']['manifest'], self::source( (int) $op['after_state']['sourceId'] ), $user_id, ! empty( $op['after_state']['package'] ) );
			if ( is_wp_error( $custom ) ) {
				return $custom;
			}
			$component = array(
				'slug'     => (string) $op['after_state']['slug'],
				'sourceId' => (int) $op['after_state']['sourceId'],
				'manifest' => $op['after_state']['manifest'],
			);
			if ( ! empty( $op['after_state']['package'] ) ) {
				$component['srcPrefix']  = (string) ( $op['after_state']['srcPrefix'] ?? '' );
				$component['editorOnly'] = ! empty( $op['after_state']['editorOnly'] );
			}
			$components[] = $component;
		}
		$names = implode( ', ', array_map( static fn( $op ) => ( 'component.remove' === $op['op'] ? '-' : '' ) . (string) $op['after_state']['displayName'], $ops ) );
		self::create_job(
			'deploy',
			(int) $changeset['id'],
			$user_id,
			array(
				'components' => $components,
				'remove'     => $remove,
				'author'     => array(
					'name'  => $user ? $user->display_name : 'vibe-coder',
					'email' => $user ? $user->user_email : 'vibe-coder@localhost',
				),
				/* translators: %s: Komponentennamen */
				'message'    => sprintf( 'Komponenten: %s', $names ),
			)
		);
		NPVC_Changesets::set_status( (int) $changeset['id'], 'building', array( 'error_message' => null ) );
		return self::summary( NPVC_Changesets::get( (int) $changeset['id'] ) );
	}

	/** Rückgängig: Rollback auf die Releases vor dem Deploy. Nur für den letzten Build. @return array|WP_Error */
	public static function revert( array $changeset, int $user_id ) {
		if ( 'applied' !== $changeset['status'] ) {
			return new WP_Error( 'npvc_changeset_state', __( 'Nur übernommene Änderungen können rückgängig gemacht werden.', 'nextpress-vibe-coder' ), array( 'status' => 409 ) );
		}
		if ( ! user_can( $user_id, NPVC_Roles::CAP_COMPONENTS ) ) {
			return new WP_Error( 'npvc_forbidden', __( 'Du darfst keine Komponenten veröffentlichen.', 'nextpress-vibe-coder' ), array( 'status' => 403 ) );
		}
		if ( self::active_job() ) {
			return new WP_Error( 'npvc_build_busy', __( 'Es läuft bereits ein Build. Bitte warten, bis er fertig ist.', 'nextpress-vibe-coder' ), array( 'status' => 409 ) );
		}
		$deploy = self::latest_job( (int) $changeset['id'], 'succeeded' );
		$last   = self::last_release_job();
		if ( ! $deploy || ! $last || (int) $last['id'] !== (int) $deploy['id'] ) {
			return new WP_Error( 'npvc_conflict', __( 'Seit dieser Änderung wurden weitere Komponenten gebaut. Nur der letzte Build kann rückgängig gemacht werden.', 'nextpress-vibe-coder' ), array( 'status' => 409 ) );
		}
		$result = (array) json_decode( (string) $deploy['result'], true );
		self::create_job(
			'rollback',
			(int) $changeset['id'],
			$user_id,
			array(
				'rollback' => array(
					'revertSha'   => $result['gitSha'] ?? null,
					'wpRelease'   => $result['previousWp'] ?? null,
					'nextRelease' => $result['previousNext'] ?? null,
				),
			)
		);
		NPVC_Changesets::set_status( (int) $changeset['id'], 'reverting', array( 'error_message' => null ) );
		return self::summary( NPVC_Changesets::get( (int) $changeset['id'] ) );
	}

	/* ------------------------------------------------------------------ */
	/* Build-Jobs                                                          */
	/* ------------------------------------------------------------------ */

	public static function job( int $id ): ?array {
		global $wpdb;
		$row = $wpdb->get_row( $wpdb->prepare( 'SELECT * FROM ' . NPVC_Db::table( 'build_jobs' ) . ' WHERE id = %d', $id ), ARRAY_A ); // phpcs:ignore
		return $row ? $row : null;
	}

	private static function create_job( string $kind, ?int $changeset_id, int $user_id, array $payload ): int {
		global $wpdb;
		$wpdb->insert(
			NPVC_Db::table( 'build_jobs' ),
			array(
				'changeset_id' => $changeset_id,
				'kind'         => $kind,
				'status'       => 'queued',
				'step'         => 'queued',
				'message'      => __( 'Wartet auf den Build-Dienst', 'nextpress-vibe-coder' ),
				'payload'      => (string) wp_json_encode( $payload ),
				'created_by'   => $user_id,
				'created_at'   => NPVC_Db::now(),
			)
		);
		return (int) $wpdb->insert_id;
	}

	/**
	 * Hängende Jobs beenden: nicht abgeholt (Builder aus) nach 15 min, laufend ohne Ende nach 60 min
	 * (länger als alle Schritt-Zeitlimits des Builders zusammen, der Builder hat dann selbst abgebrochen).
	 */
	public static function expire_jobs(): void {
		global $wpdb;
		$table = NPVC_Db::table( 'build_jobs' );
		$rows  = (array) $wpdb->get_results( // phpcs:ignore
			$wpdb->prepare( "SELECT * FROM $table WHERE (status = 'queued' AND created_at < %s) OR (status = 'running' AND started_at < %s)", gmdate( 'Y-m-d H:i:s', time() - self::QUEUE_TIMEOUT ), gmdate( 'Y-m-d H:i:s', time() - self::STALE_AFTER ) ), // phpcs:ignore
			ARRAY_A
		);
		foreach ( $rows as $job ) {
			$error = 'queued' === $job['status']
				? 'queued: Der Build-Dienst hat den Auftrag nicht abgeholt. Läuft der Container vibe-builder (docker compose ps)?'
				: 'timeout: Der Build-Dienst hat sich nicht mehr gemeldet.';
			// Nur übernehmen, wenn der Status sich nicht gerade geändert hat.
			$changed = $wpdb->query( $wpdb->prepare( "UPDATE $table SET status = 'running' WHERE id = %d AND status = %s", (int) $job['id'], $job['status'] ) ); // phpcs:ignore
			if ( 1 === (int) $changed || 'running' === $job['status'] ) {
				self::finish( $job, array( 'status' => 'failed', 'error' => $error ) );
			}
		}
	}

	public static function active_job(): ?array {
		self::expire_jobs();
		global $wpdb;
		$row = $wpdb->get_row( 'SELECT * FROM ' . NPVC_Db::table( 'build_jobs' ) . " WHERE status IN ('queued','running') ORDER BY id ASC LIMIT 1", ARRAY_A ); // phpcs:ignore
		return $row ? $row : null;
	}

	/** Neuester Job eines Changesets; mit $status nur erfolgreiche/fehlgeschlagene Deploys. */
	private static function latest_job( int $changeset_id, ?string $status = null ): ?array {
		global $wpdb;
		$table = NPVC_Db::table( 'build_jobs' );
		$row   = $status
			? $wpdb->get_row( $wpdb->prepare( "SELECT * FROM $table WHERE changeset_id = %d AND kind = 'deploy' AND status = %s ORDER BY id DESC LIMIT 1", $changeset_id, $status ), ARRAY_A ) // phpcs:ignore
			: $wpdb->get_row( $wpdb->prepare( "SELECT * FROM $table WHERE changeset_id = %d ORDER BY id DESC LIMIT 1", $changeset_id ), ARRAY_A ); // phpcs:ignore
		return $row ? $row : null;
	}

	/** Letzter Job, der Releases verändert hat (Deploy, Rebuild oder Rollback mit Erfolg). */
	private static function last_release_job(): ?array {
		global $wpdb;
		$row = $wpdb->get_row( 'SELECT * FROM ' . NPVC_Db::table( 'build_jobs' ) . " WHERE status = 'succeeded' ORDER BY id DESC LIMIT 1", ARRAY_A ); // phpcs:ignore
		return $row ? $row : null;
	}

	public static function job_brief( array $job ): array {
		$log = (string) $job['log'];
		return array(
			'id'        => (int) $job['id'],
			'kind'      => (string) $job['kind'],
			'status'    => (string) $job['status'],
			'step'      => (string) $job['step'],
			'message'   => (string) $job['message'],
			'log'       => '' !== $log ? mb_substr( $log, -4000 ) : null,
			'createdAt' => (string) $job['created_at'],
			'endedAt'   => $job['ended_at'],
		);
	}

	private static function update_job( int $id, array $fields ): void {
		global $wpdb;
		$wpdb->update( NPVC_Db::table( 'build_jobs' ), $fields, array( 'id' => $id ) );
	}

	/** Nächsten Job an den Builder geben. Laufende Jobs gelten dabei als abgebrochen (der Builder baut nur einen). */
	public static function claim(): ?array {
		global $wpdb;
		$table = NPVC_Db::table( 'build_jobs' );
		foreach ( (array) $wpdb->get_results( "SELECT * FROM $table WHERE status = 'running'", ARRAY_A ) as $stale ) { // phpcs:ignore
			self::finish( $stale, array( 'status' => 'failed', 'error' => 'intern: Der Build-Dienst wurde während des Builds neu gestartet.' ) );
		}
		$job = $wpdb->get_row( "SELECT * FROM $table WHERE status = 'queued' ORDER BY id ASC LIMIT 1", ARRAY_A ); // phpcs:ignore
		if ( ! $job ) {
			return null;
		}
		// Atomar übernehmen (falls zwei Builder-Instanzen laufen).
		$claimed = $wpdb->query( $wpdb->prepare( "UPDATE $table SET status = 'running', step = 'start', started_at = %s WHERE id = %d AND status = 'queued'", NPVC_Db::now(), (int) $job['id'] ) ); // phpcs:ignore
		if ( 1 !== (int) $claimed ) {
			return null;
		}
		$payload = (array) json_decode( (string) $job['payload'], true );
		$out     = array(
			'id'   => (int) $job['id'],
			'kind' => (string) $job['kind'],
		);
		if ( 'rollback' === $job['kind'] ) {
			$out['rollback'] = $payload['rollback'] ?? null;
		} else {
			$out['components'] = array();
			foreach ( (array) ( $payload['components'] ?? array() ) as $component ) {
				$source = self::source( (int) $component['sourceId'] );
				if ( ! $source ) {
					self::finish( self::job( (int) $job['id'] ), array( 'status' => 'failed', 'error' => 'prepare: Die Quelle der Komponente wurde gelöscht.' ) );
					return null;
				}
				$entry = array(
					'slug'     => (string) $component['slug'],
					'manifest' => $component['manifest'],
					'files'    => $source['files'],
				);
				if ( isset( $component['srcPrefix'] ) ) {
					$entry['srcPrefix']  = (string) $component['srcPrefix'];
					$entry['editorOnly'] = ! empty( $component['editorOnly'] );
				}
				$out['components'][] = $entry;
			}
			$out['remove']   = array_values( array_map( 'strval', (array) ( $payload['remove'] ?? array() ) ) );
			$out['packages'] = self::packages_for_builder();
			$out['author']   = $payload['author'] ?? null;
			$out['message']  = $payload['message'] ?? null;
		}
		$not_found = (int) getenv( 'NOT_FOUND_ID' );
		if ( ! $not_found ) {
			$page      = get_page_by_path( '404-not-found' );
			$not_found = $page ? (int) $page->ID : 0;
		}
		$out['buildEnv'] = $not_found ? array( 'NOT_FOUND_ID' => (string) $not_found ) : array();
		return $out;
	}

	public static function progress( array $job, string $step, string $message, ?string $log ): void {
		$fields = array(
			'step'    => mb_substr( sanitize_key( $step ), 0, 40 ),
			'message' => mb_substr( sanitize_text_field( $message ), 0, 500 ),
		);
		if ( null !== $log && '' !== $log ) {
			$fields['log'] = self::clean_log( $log );
		}
		self::update_job( (int) $job['id'], $fields );
	}

	/** Build-Log begrenzen; Pfade im Builder sind harmlos, Secrets kennt der Build nicht. */
	private static function clean_log( string $log ): string {
		$log = wp_check_invalid_utf8( $log, true );
		return mb_substr( $log, -20000 );
	}

	/** Ergebnis des Builders übernehmen. */
	public static function finish( array $job, array $result ): void {
		$status = in_array( $result['status'] ?? '', array( 'succeeded', 'failed', 'rolled_back' ), true ) ? $result['status'] : 'failed';
		$error  = isset( $result['error'] ) ? self::clean_log( (string) $result['error'] ) : null;
		$keep   = array_intersect_key( $result, array_flip( array( 'status', 'wpRelease', 'nextRelease', 'previousWp', 'previousNext', 'gitSha' ) ) );
		self::update_job(
			(int) $job['id'],
			array(
				'status'   => $status,
				'step'     => 'succeeded' === $status ? 'done' : 'failed',
				'message'  => 'succeeded' === $status ? __( 'Fertig', 'nextpress-vibe-coder' ) : mb_substr( (string) strtok( (string) $error, "\n" ), 0, 500 ),
				'log'      => $error ? $error : $job['log'],
				'result'   => (string) wp_json_encode( $keep ),
				'ended_at' => NPVC_Db::now(),
			)
		);
		$changeset_id = (int) $job['changeset_id'];
		if ( ! $changeset_id ) {
			return;
		}
		$ok    = 'succeeded' === $status;
		$event = '';
		if ( 'rollback' === $job['kind'] ) {
			NPVC_Changesets::set_status( $changeset_id, $ok ? 'reverted' : 'applied', $ok ? array( 'reverted_at' => NPVC_Db::now(), 'reverted_by' => (int) $job['created_by'] ) : array( 'error_message' => __( 'Das Zurücksetzen ist fehlgeschlagen. Die Komponente ist weiter aktiv.', 'nextpress-vibe-coder' ) ) );
			$event = $ok ? 'reverted' : 'revert_failed';
		} else {
			$message = $ok ? null : ( 'rolled_back' === $status
				? __( 'Der Build ist fehlgeschlagen; die Seite wurde auf den vorherigen Stand zurückgesetzt.', 'nextpress-vibe-coder' )
				: __( 'Der Build ist fehlgeschlagen. Die Seite ist unverändert.', 'nextpress-vibe-coder' ) );
			NPVC_Changesets::set_status( $changeset_id, $ok ? 'applied' : 'failed', $ok ? array( 'applied_at' => NPVC_Db::now(), 'applied_by' => (int) $job['created_by'] ) : array( 'error_message' => $message ) );
			global $wpdb;
			$wpdb->update( NPVC_Db::table( 'changeset_ops' ), array( 'status' => $ok ? 'applied' : 'pending' ), array( 'changeset_id' => $changeset_id ) );
			$event = $ok ? 'built' : 'build_failed';
		}
		$changeset = NPVC_Changesets::get( $changeset_id );
		if ( $changeset && (int) $changeset['conversation_id'] > 0 ) {
			NPVC_Runs::add_message( (int) $changeset['conversation_id'], null, 'system_note', array( array( 'type' => 'changeset_event', 'changesetId' => $changeset_id, 'event' => $event ) ) );
		}
	}

	/** Builder meldet: Next läuft mit dem Basis-Release (Image-Update). Hochgeladene Komponenten neu bauen. */
	public static function rebuild_request(): array {
		if ( self::active_job() ) {
			return array( 'queued' => false );
		}
		$last = self::last_release_job();
		if ( $last && 'rebuild' === $last['kind'] && strtotime( (string) $last['ended_at'] . ' UTC' ) > time() - 600 ) {
			return array( 'queued' => false ); // gerade erst neu gebaut: nicht in einer Schleife bauen
		}
		global $wpdb;
		$recent_fail = $wpdb->get_var( $wpdb->prepare( 'SELECT COUNT(*) FROM ' . NPVC_Db::table( 'build_jobs' ) . " WHERE kind = 'rebuild' AND status = 'failed' AND ended_at > %s", gmdate( 'Y-m-d H:i:s', time() - 6 * HOUR_IN_SECONDS ) ) ); // phpcs:ignore
		if ( (int) $recent_fail >= 2 ) {
			return array( 'queued' => false );
		}
		return array( 'queued' => true, 'jobId' => self::create_job( 'rebuild', null, 0, array( 'components' => array() ) ) );
	}

	/** Quellen ohne Bezug zu einem Changeset nach 30 Tagen löschen. */
	public static function gc(): void {
		self::expire_jobs();
		global $wpdb;
		$sources = NPVC_Db::table( 'component_sources' );
		$ops     = NPVC_Db::table( 'changeset_ops' );
		$wpdb->query( // phpcs:ignore
			$wpdb->prepare( "DELETE s FROM $sources s LEFT JOIN $ops o ON o.target_type = 'component' AND o.target_id = s.id WHERE o.id IS NULL AND s.created_at < %s", gmdate( 'Y-m-d H:i:s', time() - 30 * DAY_IN_SECONDS ) ) // phpcs:ignore
		);
	}
}
