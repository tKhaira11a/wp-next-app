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

	const ABILITIES       = array( 'component-analyze', 'component-file-read', 'project-file-find', 'component-edit', 'component-write', 'component-propose', 'component-remove', 'component-build-status' );
	const MAX_BYTES       = 5242880;
	const MAX_ENTRIES     = 200;
	const UPLOAD_EXT      = '/\.(tsx|ts|jsx|js|css|scss|svg|png|jpe?g|webp|gif|woff2|json|zip)$/i';
	/** Arten von Quellversionen (M7): Upload, nachgereichte Dateien, AI-Code (neu), AI-Anpassung, Wiederherstellung. */
	const SOURCE_KINDS = array( 'upload', 'upload-add', 'ai', 'ai-edit', 'restore' );
	const KIND_LABELS  = array(
		'upload'     => 'Upload',
		'upload-add' => 'Dateien nachgereicht',
		'ai'         => 'von der AI geschrieben',
		'ai-edit'    => 'AI-Anpassung',
		'restore'    => 'wiederhergestellt',
	);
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
	public static function store_source( int $user_id, int $conversation_id, string $kind, string $name, array $files, array $meta = array() ) {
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
				'kind'            => in_array( $kind, self::SOURCE_KINDS, true ) ? $kind : 'upload',
				'name'            => mb_substr( sanitize_text_field( $name ), 0, 200 ),
				'files'           => (string) wp_json_encode( $out ),
				'parent_id'       => isset( $meta['parent_id'] ) ? (int) $meta['parent_id'] : null,
				'origin_id'       => (int) ( $meta['origin_id'] ?? 0 ),
				'revision'        => max( 1, (int) ( $meta['revision'] ?? 1 ) ),
				'changes'         => isset( $meta['changes'] ) ? NPVC_Db::encode( array_values( (array) $meta['changes'] ) ) : null,
				'created_at'      => NPVC_Db::now(),
			)
		);
		$id = (int) $wpdb->insert_id;
		if ( $id && empty( $meta['origin_id'] ) ) {
			$wpdb->update( NPVC_Db::table( 'component_sources' ), array( 'origin_id' => $id ), array( 'id' => $id ) );
		}
		return $id;
	}

	/* ------------------------------------------------------------------ */
	/* Versionen (M7)                                                      */
	/* ------------------------------------------------------------------ */

	/** Erste Version der Kette (Upload oder AI-Code). */
	public static function origin_id( array $source ): int {
		return (int) ( $source['origin_id'] ?? 0 ) ?: (int) ( $source['id'] ?? 0 );
	}

	/** Alle Versionen einer Kette (aufsteigend), optional nur bis $upto. @return array<int,array> */
	public static function chain( int $origin, ?int $upto = null ): array {
		global $wpdb;
		$rows = (array) $wpdb->get_results( // phpcs:ignore
			$wpdb->prepare( 'SELECT * FROM ' . NPVC_Db::table( 'component_sources' ) . ' WHERE (id = %d OR origin_id = %d) AND id <= %d ORDER BY id ASC', $origin, $origin, $upto ?? PHP_INT_MAX ), // phpcs:ignore
			ARRAY_A
		);
		return array_map( array( __CLASS__, 'decode_source' ), $rows );
	}

	/** Komponenten-Quellen einer Unterhaltung: je Kette die neueste Version. */
	public static function conversation_sources( int $conversation_id, int $user_id ): array {
		global $wpdb;
		$rows = (array) $wpdb->get_results( // phpcs:ignore
			$wpdb->prepare( 'SELECT id, origin_id, name, kind, revision FROM ' . NPVC_Db::table( 'component_sources' ) . ' WHERE conversation_id = %d AND user_id = %d ORDER BY id ASC', $conversation_id, $user_id ), // phpcs:ignore
			ARRAY_A
		);
		$latest = array();
		foreach ( $rows as $row ) {
			$latest[ (int) $row['origin_id'] ?: (int) $row['id'] ] = array(
				'id'       => (int) $row['id'],
				'name'     => (string) $row['name'],
				'revision' => (int) $row['revision'],
			);
		}
		return array_values( $latest );
	}

	/** Neueste Version der Kette, zu der $source gehört. */
	public static function latest( array $source ): array {
		$chain = self::chain( self::origin_id( $source ) );
		return $chain ? end( $chain ) : $source;
	}

	/** Stand des Users (ohne AI-Anpassungen) und AI-Protokoll bis zu dieser Version. */
	public static function state( array $source ): array {
		$chain = self::chain( self::origin_id( $source ), (int) $source['id'] );
		return NPVC_Source_Revisions::base_state( $chain ? $chain : array( $source ) );
	}

	/** Änderungen der AI gegenüber dem Stand des Users, mit Diff (für Changeset und Commit). */
	public static function ai_changes( array $source, int $max_diff_lines = 400 ): array {
		$state = self::state( $source );
		if ( ! $state['ai'] ) {
			return array();
		}
		return NPVC_Source_Revisions::changes( $state['base'], NPVC_Source_Revisions::to_map( $source['files'] ), $state['ai'], $max_diff_lines );
	}

	/** Version kurz beschreiben (für das Modell). */
	public static function revision_brief( array $source ): array {
		$chain = self::chain( self::origin_id( $source ) );
		return array(
			'source_id' => (int) $source['id'],
			'revision'  => (int) ( $source['revision'] ?? 1 ),
			'latest'    => $chain ? (int) end( $chain )['id'] === (int) $source['id'] : true,
			'history'   => array_map(
				static fn( $r ) => sprintf( 'v%d (source_id %d): %s', (int) $r['revision'], (int) $r['id'], self::KIND_LABELS[ $r['kind'] ] ?? $r['kind'] ),
				$chain
			),
		);
	}

	/**
	 * Dateien zu einer bestehenden Quelle nachreichen (neue Version, Art upload-add). Gleiche Pfade
	 * ersetzen die bisherige Datei. Die AI setzt danach die Integration fort.
	 *
	 * @param array<int, array{path:string,data:string}> $files
	 * @return int|WP_Error neue source_id
	 */
	public static function add_files( array $source, int $user_id, string $name, array $files ) {
		$latest = self::latest( $source );
		$map    = NPVC_Source_Revisions::to_map( $latest['files'] );
		$changes = array();
		foreach ( $files as $file ) {
			$path = NPVC_Source_Revisions::clean_path( (string) $file['path'] );
			if ( null === $path ) {
				continue;
			}
			$exists = array_key_exists( $path, $map );
			if ( $exists && $map[ $path ] === $file['data'] ) {
				continue;
			}
			$map[ $path ] = (string) $file['data'];
			$changes[]    = array( 'path' => $path, 'action' => $exists ? 'modified' : 'added', 'by' => 'user', 'reason' => sprintf( 'nachgereicht (%s)', $name ) );
		}
		if ( ! $changes ) {
			return new WP_Error( 'npvc_source_unchanged', __( 'Die Dateien sind schon in der Komponente enthalten.', 'nextpress-vibe-coder' ), array( 'status' => 400 ) );
		}
		return self::store_revision( $latest, $user_id, 'upload-add', $map, $changes );
	}

	/** Neue Version aus einer Map anlegen. @return int|WP_Error */
	public static function store_revision( array $parent, int $user_id, string $kind, array $map, array $changes ) {
		$files = array();
		foreach ( $map as $path => $data ) {
			$files[] = array(
				'path' => (string) $path,
				'data' => (string) $data,
			);
		}
		return self::store_source(
			$user_id,
			(int) $parent['conversation_id'],
			$kind,
			(string) $parent['name'],
			$files,
			array(
				'parent_id' => (int) $parent['id'],
				'origin_id' => self::origin_id( $parent ),
				'revision'  => (int) ( $parent['revision'] ?? 1 ) + 1,
				'changes'   => $changes,
			)
		);
	}

	/**
	 * Eine frühere Version wiederherstellen (z. B. den Stand vor den AI-Anpassungen). Legt eine neue
	 * Version an; offene Vorschläge dieser Komponente werden aus dem Entwurf entfernt.
	 *
	 * @return array|WP_Error {sourceId, revision}
	 */
	public static function restore( array $source, int $target_id, int $user_id ) {
		$chain  = self::chain( self::origin_id( $source ) );
		$target = null;
		foreach ( $chain as $row ) {
			if ( (int) $row['id'] === $target_id ) {
				$target = $row;
			}
		}
		if ( ! $target ) {
			return new WP_Error( 'npvc_source_not_found', __( 'Diese Version gibt es nicht.', 'nextpress-vibe-coder' ), array( 'status' => 404 ) );
		}
		$latest = end( $chain );
		$id     = self::store_revision( $latest, $user_id, 'restore', NPVC_Source_Revisions::to_map( $target['files'] ), array( array( 'path' => '*', 'action' => 'restored', 'by' => 'user', 'reason' => sprintf( 'Version %d wiederhergestellt', (int) $target['revision'] ) ) ) );
		if ( is_wp_error( $id ) ) {
			return $id;
		}
		$ids = array_map( static fn( $r ) => (int) $r['id'], $chain );
		$open = NPVC_Changesets::open_for( (int) $source['conversation_id'], 'code' );
		if ( $open ) {
			global $wpdb;
			foreach ( NPVC_Changesets::ops( (int) $open['id'] ) as $op ) {
				if ( in_array( (int) ( $op['after_state']['sourceId'] ?? 0 ), $ids, true ) ) {
					$wpdb->delete( NPVC_Db::table( 'changeset_ops' ), array( 'id' => (int) $op['id'] ) );
				}
			}
		}
		return array(
			'sourceId' => (int) $id,
			'revision' => (int) $latest['revision'] + 1,
		);
	}

	public static function source( int $id ): ?array {
		global $wpdb;
		$row = $wpdb->get_row( $wpdb->prepare( 'SELECT * FROM ' . NPVC_Db::table( 'component_sources' ) . ' WHERE id = %d', $id ), ARRAY_A ); // phpcs:ignore
		return $row ? self::decode_source( $row ) : null;
	}

	private static function decode_source( array $row ): array {
		$row['files']    = (array) json_decode( (string) $row['files'], true );
		$row['analysis'] = ! empty( $row['analysis'] ) ? json_decode( (string) $row['analysis'], true ) : null;
		$row['changes']  = ! empty( $row['changes'] ) ? (array) json_decode( (string) $row['changes'], true ) : array();
		$row['revision'] = (int) ( $row['revision'] ?? 1 );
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
	 * nur für User mit unfiltered_html (Administratoren). Der Block muss aus einem Upload stammen:
	 * Die AI darf ihn anpassen (M7), aber keinen Editor-Block von Grund auf erfinden. Deshalb muss
	 * die block.json des Blocks im Stand des Users (Upload + Nachgereichtes) liegen.
	 *
	 * @return true|WP_Error
	 */
	public static function check_custom_block( array $manifest, ?array $source, int $user_id ) {
		if ( empty( $manifest['block'] ) ) {
			return true;
		}
		$origin = $source ? self::origin_row( $source ) : null;
		if ( ! $origin || 'upload' !== ( $origin['kind'] ?? '' ) ) {
			return new WP_Error( 'npvc_custom_block_source', __( 'Eigener Gutenberg-Block-Code ist nur aus einem Upload erlaubt. Die AI darf ihn anpassen, aber keinen Editor-Block von Grund auf schreiben.', 'nextpress-vibe-coder' ), array( 'status' => 403 ) );
		}
		if ( ! user_can( $user_id, 'unfiltered_html' ) ) {
			return new WP_Error( 'npvc_custom_block_forbidden', __( 'Eigenen Gutenberg-Block-Code dürfen nur Administratoren übernehmen (Recht unfiltered_html): Der Code läuft im WP-Admin aller Redakteure.', 'nextpress-vibe-coder' ), array( 'status' => 403 ) );
		}
		if ( (int) ( $origin['id'] ?? 0 ) !== (int) ( $source['id'] ?? 0 ) ) {
			$dir   = trim( (string) ( $manifest['block']['dir'] ?? '' ), '/' );
			$state = self::state( $source );
			if ( ! array_key_exists( $dir . '/block.json', $state['base'] ) ) {
				/* translators: %s: Ordner */
				return new WP_Error( 'npvc_custom_block_new', sprintf( __( 'Der Block in „%s“ stammt nicht aus dem Upload. Die AI darf Blöcke aus dem Upload anpassen, aber keine neuen anlegen oder verschieben.', 'nextpress-vibe-coder' ), $dir ), array( 'status' => 403 ) );
			}
		}
		return true;
	}

	/** Erste Version der Kette (ohne Datenbank, wenn $source selbst die erste ist). */
	private static function origin_row( array $source ): ?array {
		$origin = self::origin_id( $source );
		return ( ! $origin || (int) ( $source['id'] ?? 0 ) === $origin ) ? $source : self::source( $origin );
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
	 * passendem Namen (z. B. in einem Ordner „FehlendeDatein“), die man dorthin legen könnte.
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

	/** Kurzfassung der AI-Änderungen (ohne Diff) für das Modell. */
	private static function changes_brief( array $source ): array {
		return array_map(
			static fn( $c ) => trim( $c['action'] . ' ' . $c['path'] . ( isset( $c['from'] ) ? ' (from ' . $c['from'] . ')' : '' ) . ( $c['reason'] ? ': ' . $c['reason'] : '' ) ),
			self::ai_changes( $source, 0 )
		);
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
		$source   = self::latest( $source );
		$analysis = self::analyze( $source, isset( $input['entry'] ) ? (string) $input['entry'] : null );
		if ( is_wp_error( $analysis ) ) {
			return $analysis;
		}
		$blocks  = ! empty( $analysis['draftManifests'] );
		$ok      = (bool) ( $analysis['analysis']['ok'] ?? false );
		$missing = self::missing_files( $analysis, $source );
		if ( $blocks ) {
			$next = $ok
				? 'All checks pass. Propose all blocks from draftManifests together in one component-propose call (manifests, same source_id). Keep block, blockName, cpt.slug, token.name and the field keys (the block code uses them). Fill displayName, description, whenToUse, field labels/types and the parent\'s render.props (map fields and children to the props of the Next component). Only administrators may apply it.'
				: 'The upload contains its own Gutenberg block code. You may adapt the uploaded files with component-edit, staying as close to the original as possible; keep its own editor (e.g. icon picker, sync of entries) instead of replacing it by generated fields, and never create new block.json files. First present an integration plan to the user: for each file what you will change and why (fix import paths, move or copy files from helper folders to where the imports point, use existing project files found with project-file-find instead of copies), plus the files that are still missing (import and where it is needed) so the user can upload them to this same component. Wait for the user\'s confirmation, then apply the plan with component-edit and run component-analyze again.';
		} else {
			$next = $ok
				? 'Review draftManifest (displayName, description, whenToUse in the user\'s language; field labels), then call component-propose with source_id and the manifest.'
				: 'Fix the problems with component-edit (adapt this source; propose the plan to the user first if you change more than a few lines), or tell the user what is missing. Allowed packages: ' . implode( ', ', (array) ( $analysis['allowedPackages'] ?? array() ) ) . '.';
		}
		return array(
			'source_id'      => (int) $source['id'],
			'version'        => self::revision_brief( $source ),
			'analysis'       => self::analysis_brief( $analysis ),
			'missing'        => $missing,
			'aiChanges'      => self::changes_brief( $source ),
			'draftManifest'  => $analysis['draftManifest'] ?? null,
			'draftManifests' => $blocks ? $analysis['draftManifests'] : null,
			'existing'       => self::existing_slugs(),
			'code'           => ! empty( $input['include_code'] ) ? self::source_code( $source ) : null,
			'next'           => $next,
		);
	}

	public static function ability_file_read( $input = null ) {
		$ctx = self::run_context();
		if ( is_wp_error( $ctx ) ) {
			return $ctx;
		}
		$source = self::own_source( (int) ( $input['source_id'] ?? 0 ), $ctx['conv'] );
		if ( is_wp_error( $source ) ) {
			return $source;
		}
		$source = self::latest( $source );
		$map    = NPVC_Source_Revisions::to_map( $source['files'] );
		$path   = NPVC_Source_Revisions::clean_path( (string) ( $input['path'] ?? '' ) );
		if ( null === $path || ! array_key_exists( $path, $map ) ) {
			return new WP_Error( 'npvc_file_not_found', sprintf( 'No file "%1$s" in source %2$d. Files: %3$s', (string) ( $input['path'] ?? '' ), (int) $source['id'], implode( ', ', array_keys( $map ) ) ), array( 'status' => 404 ) );
		}
		$data = $map[ $path ];
		if ( ! preg_match( NPVC_Source_Revisions::TEXT_EXT, $path ) || ! NPVC_Source_Revisions::is_text( $data ) ) {
			return array(
				'source_id' => (int) $source['id'],
				'path'      => $path,
				'binary'    => true,
				'bytes'     => strlen( $data ),
			);
		}
		$lines  = explode( "\n", $data );
		$offset = max( 1, (int) ( $input['offset'] ?? 1 ) );
		$slice  = array_slice( $lines, $offset - 1, 2000 );
		$text   = implode( "\n", $slice );
		if ( strlen( $text ) > 60000 ) {
			$text = substr( $text, 0, 60000 );
		}
		return array(
			'source_id'  => (int) $source['id'],
			'path'       => $path,
			'totalLines' => count( $lines ),
			'fromLine'   => $offset,
			'content'    => $text,
		);
	}

	public static function ability_project_find( $input = null ) {
		$ctx = self::run_context();
		if ( is_wp_error( $ctx ) ) {
			return $ctx;
		}
		$query = trim( (string) ( $input['query'] ?? '' ) );
		if ( '' === $query ) {
			return new WP_Error( 'npvc_query', 'query is required (an import path like "@/utils/cn" or a name like "cn").', array( 'status' => 400 ) );
		}
		$response = NPVC_Builder_Client::request( 'POST', '/project/find', array( 'query' => mb_substr( $query, 0, 200 ) ), 20 );
		if ( is_wp_error( $response ) ) {
			return $response;
		}
		$files = (array) ( $response['body']['files'] ?? array() );
		return array(
			'query'              => $query,
			'files'              => $files,
			'importablePrefixes' => (array) ( $response['body']['importablePrefixes'] ?? array() ),
			'note'               => $files ? 'Import only files with importable: true (via their alias). Everything else must be inside the package and imported relatively.' : 'Not in the project: the file has to be part of the package (imported relatively).',
		);
	}

	public static function ability_edit( $input = null ) {
		$ctx = self::run_context();
		if ( is_wp_error( $ctx ) ) {
			return $ctx;
		}
		$source = self::own_source( (int) ( $input['source_id'] ?? 0 ), $ctx['conv'] );
		if ( is_wp_error( $source ) ) {
			return $source;
		}
		$latest = self::latest( $source );
		$state  = self::state( $latest );
		$result = NPVC_Source_Revisions::apply_edits( NPVC_Source_Revisions::to_map( $latest['files'] ), (array) ( $input['changes'] ?? array() ), $state['base'] );
		if ( is_wp_error( $result ) ) {
			return $result;
		}
		if ( ! $result['changes'] ) {
			return new WP_Error( 'npvc_edit', 'Nothing changed (the files already have this content).', array( 'status' => 400 ) );
		}
		$total = array_sum( array_map( 'strlen', $result['map'] ) );
		if ( $total > self::MAX_BYTES ) {
			return new WP_Error( 'npvc_source_size', 'The source would be larger than 5 MB.', array( 'status' => 413 ) );
		}
		$id = self::store_revision( $latest, $ctx['uid'], 'ai-edit', $result['map'], $result['changes'] );
		if ( is_wp_error( $id ) ) {
			return $id;
		}
		$analysis = self::ability_analyze( array( 'source_id' => $id ) );
		if ( is_wp_error( $analysis ) ) {
			return $analysis;
		}
		$analysis['applied'] = array_map( static fn( $c ) => trim( $c['action'] . ' ' . $c['path'] . ( isset( $c['from'] ) ? ' (from ' . $c['from'] . ')' : '' ) ), $result['changes'] );
		return $analysis;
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
		// Immer die neueste Version (nach AI-Anpassungen oder nachgereichten Dateien).
		$source = self::latest( $source );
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
					'revision'    => (int) $source['revision'],
					'aiChanges'   => count( self::ai_changes( $source, 0 ) ),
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
			if ( ! empty( $after['customBlock'] ) || ! empty( $after['manifest']['block'] ) ) {
				$details[] = __( 'Enthält eigenen Gutenberg-Code: Er läuft im WP-Admin im Browser aller Redakteure. Nur Administratoren können das übernehmen.', 'nextpress-vibe-coder' );
			}
			$source  = self::source( (int) ( $after['sourceId'] ?? 0 ) );
			$changes = $source ? self::ai_changes( $source ) : array();
			if ( $changes ) {
				$created   = count( array_filter( $changes, static fn( $c ) => $c['aiCreated'] ) );
				$details[] = $created
					/* translators: 1: Anzahl Dateien, 2: davon neu */
					? sprintf( __( 'AI-Anpassungen am Upload: %1$d Dateien, davon %2$d von der AI erstellt. Details unten.', 'nextpress-vibe-coder' ), count( $changes ), $created )
					/* translators: %d: Anzahl Dateien */
					: sprintf( __( 'AI-Anpassungen am Upload: %d Dateien. Details unten.', 'nextpress-vibe-coder' ), count( $changes ) );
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
				'changes' => $changes,
				'source'  => $source && $changes ? array(
					'id'       => (int) $source['id'],
					'baseId'   => self::user_revision_id( $source ),
					'revision' => (int) $source['revision'],
				) : null,
			);
		}
		if ( in_array( $changeset['status'], array( 'building', 'reverting' ), true ) ) {
			self::expire_jobs();
			$changeset = NPVC_Changesets::get( (int) $changeset['id'] ) ?? $changeset;
		}
		$job = self::latest_job( (int) $changeset['id'] );
		return array(
			'id'             => (int) $changeset['id'],
			'conversationId' => (int) $changeset['conversation_id'],
			'kind'           => 'code',
			'status'    => (string) $changeset['status'],
			'createdAt' => (string) $changeset['created_at'],
			'appliedAt' => $changeset['applied_at'],
			'error'     => $changeset['error_message'],
			'items'     => $items,
			'build'     => $job ? self::job_brief( $job ) : null,
		);
	}

	/** Letzte Version bis $source, die der User geliefert hat (Upload, Nachgereichtes, Wiederherstellung). */
	public static function user_revision_id( array $source ): int {
		$id = self::origin_id( $source );
		foreach ( self::chain( self::origin_id( $source ), (int) $source['id'] ) as $row ) {
			if ( 'ai-edit' !== $row['kind'] ) {
				$id = (int) $row['id'];
			}
		}
		return $id;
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
			$custom = self::check_custom_block( (array) $op['after_state']['manifest'], self::source( (int) $op['after_state']['sourceId'] ), $user_id );
			if ( is_wp_error( $custom ) ) {
				return $custom;
			}
			$components[] = array(
				'slug'     => (string) $op['after_state']['slug'],
				'sourceId' => (int) $op['after_state']['sourceId'],
				'manifest' => $op['after_state']['manifest'],
			);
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
					'revertBase'  => $result['gitBase'] ?? null,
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
				// M7: Stand vor den AI-Anpassungen zuerst committen (Nachvollziehbarkeit im Repo).
				$changes = self::ai_changes( $source, 0 );
				if ( $changes ) {
					$entry['baseFiles'] = NPVC_Source_Revisions::from_map( self::state( $source )['base'] );
					$entry['changes']   = array_map(
						static fn( $c ) => array_filter(
							array(
								'path'   => $c['path'],
								'action' => $c['action'],
								'from'   => $c['from'] ?? null,
								'reason' => $c['reason'],
							)
						),
						$changes
					);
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
			// Ganze Versionsketten: eine Kette bleibt, solange irgendeine ihrer Versionen in einem Changeset steht
			// (der Stand vor den AI-Anpassungen wird aus früheren Versionen gebildet).
			$wpdb->prepare( "DELETE s FROM $sources s WHERE s.created_at < %s AND NOT EXISTS ( SELECT 1 FROM $ops o JOIN $sources r ON r.id = o.target_id WHERE o.target_type = 'component' AND ( r.origin_id = s.origin_id OR r.id = s.origin_id OR r.origin_id = s.id ) ) AND NOT EXISTS ( SELECT 1 FROM $sources n WHERE ( n.origin_id = s.origin_id OR n.origin_id = s.id ) AND n.created_at >= %s )", gmdate( 'Y-m-d H:i:s', time() - 30 * DAY_IN_SECONDS ), gmdate( 'Y-m-d H:i:s', time() - 30 * DAY_IN_SECONDS ) ) // phpcs:ignore
		);
	}
}
