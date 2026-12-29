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
 * Versionen einer Komponenten-Quelle (M7). Ein Upload wird nie überschrieben: Nachgereichte Dateien
 * (upload-add), AI-Anpassungen (ai-edit) und Wiederherstellungen (restore) sind neue Zeilen mit
 * parent_id/origin_id. Hier liegen die reinen Funktionen (ohne Datenbank, testbar):
 * Änderungen anwenden, Stand vor den AI-Anpassungen bestimmen, Änderungsliste und Diff.
 *
 * Dateien als Map Pfad => Bytes. Änderungen: {path, action, from?, by, reason}; action ∈
 * added | modified | moved | copied | deleted, by ∈ user | ai.
 */
final class NPVC_Source_Revisions {

	/** Textdateien, die die AI schreiben darf. */
	const TEXT_EXT = '/\.(tsx|ts|jsx|js|css|scss|json|svg)$/i';
	const MAX_EDITS = 40;
	const MAX_FILE  = 200000;

	/** @param array<int, array{path:string,content:string}> $files base64 wie in component_sources. */
	public static function to_map( array $files ): array {
		$map = array();
		foreach ( $files as $file ) {
			$map[ (string) $file['path'] ] = (string) base64_decode( (string) $file['content'] ); // phpcs:ignore WordPress.PHP.DiscouragedPHPFunctions
		}
		return $map;
	}

	/** @return array<int, array{path:string,content:string}> */
	public static function from_map( array $map ): array {
		ksort( $map, SORT_STRING );
		$out = array();
		foreach ( $map as $path => $data ) {
			$out[] = array(
				'path'    => (string) $path,
				'content' => base64_encode( (string) $data ), // phpcs:ignore WordPress.PHP.DiscouragedPHPFunctions
			);
		}
		return $out;
	}

	/** Pfad prüfen: relativ, ohne .., ohne Steuerzeichen. @return string|null bereinigter Pfad */
	public static function clean_path( string $path ): ?string {
		$path = (string) preg_replace( '#/+#', '/', trim( str_replace( '\\', '/', $path ) ) );
		while ( str_starts_with( $path, './' ) ) {
			$path = substr( $path, 2 );
		}
		if ( '' === $path || strlen( $path ) > 200 || str_starts_with( $path, '/' ) || preg_match( '/[\x00-\x1f<>:"|?*]/', $path ) ) {
			return null;
		}
		// Wie der Builder (sources.ts SEGMENT): nur Buchstaben, Ziffern, _ . -
		foreach ( explode( '/', $path ) as $part ) {
			if ( ! preg_match( '/^[A-Za-z0-9_][A-Za-z0-9_.-]*$/', $part ) ) {
				return null;
			}
		}
		return $path;
	}

	/** Gültiges UTF-8 ohne Nullbytes (ohne mbstring). */
	public static function is_text( string $data ): bool {
		return '' === $data || ( 1 === preg_match( '//u', $data ) && ! str_contains( $data, "\0" ) );
	}

	private static function is_block_json( string $path ): bool {
		return 'block.json' === basename( $path );
	}

	/**
	 * AI-Änderungen anwenden.
	 *
	 * @param array<string,string> $map        aktueller Stand
	 * @param array<int,array>     $edits      {action: write|replace|move|copy|delete, path, to?, content?, find?, replace?, reason}
	 * @param array<string,string> $base       Stand des Users (Upload + Nachgereichtes): neue block.json sind nur erlaubt, wo es dort schon eine gab
	 * @return array{map: array<string,string>, changes: array<int,array>}|WP_Error
	 */
	public static function apply_edits( array $map, array $edits, array $base ) {
		if ( ! $edits ) {
			return new WP_Error( 'npvc_edit', 'changes is empty.', array( 'status' => 400 ) );
		}
		if ( count( $edits ) > self::MAX_EDITS ) {
			return new WP_Error( 'npvc_edit', sprintf( 'At most %d changes per call; split them into several calls.', self::MAX_EDITS ), array( 'status' => 400 ) );
		}
		$changes = array();
		foreach ( array_values( $edits ) as $i => $edit ) {
			$n      = $i + 1;
			$action = (string) ( $edit['action'] ?? '' );
			$path   = self::clean_path( (string) ( $edit['path'] ?? '' ) );
			$reason = trim( (string) ( $edit['reason'] ?? '' ) );
			if ( null === $path ) {
				return new WP_Error( 'npvc_edit', sprintf( 'Change %d: invalid path "%s" (relative path inside the package, no "..").', $n, (string) ( $edit['path'] ?? '' ) ), array( 'status' => 400 ) );
			}
			if ( '' === $reason ) {
				return new WP_Error( 'npvc_edit', sprintf( 'Change %d (%s): reason is required (short explanation for the user).', $n, $path ), array( 'status' => 400 ) );
			}
			$reason = function_exists( 'mb_substr' ) ? mb_substr( $reason, 0, 300 ) : substr( $reason, 0, 300 );
			$exists = array_key_exists( $path, $map );
			switch ( $action ) {
				case 'write':
					$content = (string) ( $edit['content'] ?? '' );
					if ( ! preg_match( self::TEXT_EXT, $path ) ) {
						return new WP_Error( 'npvc_edit', sprintf( 'Change %d: only text files can be written (%s).', $n, '.tsx .ts .jsx .js .css .scss .json .svg' ), array( 'status' => 400 ) );
					}
					if ( strlen( $content ) > self::MAX_FILE ) {
						return new WP_Error( 'npvc_edit', sprintf( 'Change %d: %s is too large.', $n, $path ), array( 'status' => 400 ) );
					}
					if ( ! $exists && self::is_block_json( $path ) && ! array_key_exists( $path, $base ) ) {
						return self::new_block_error( $n, $path );
					}
					if ( $exists && $map[ $path ] === $content ) {
						continue 2;
					}
					$map[ $path ] = $content;
					$changes[]    = array( 'path' => $path, 'action' => $exists ? 'modified' : 'added', 'by' => 'ai', 'reason' => $reason );
					break;
				case 'replace':
					if ( ! $exists ) {
						return new WP_Error( 'npvc_edit', sprintf( 'Change %d: %s does not exist.', $n, $path ), array( 'status' => 400 ) );
					}
					$find = (string) ( $edit['find'] ?? '' );
					if ( '' === $find ) {
						return new WP_Error( 'npvc_edit', sprintf( 'Change %d: find is required for replace.', $n ), array( 'status' => 400 ) );
					}
					$count = substr_count( $map[ $path ], $find );
					if ( 1 !== $count ) {
						return new WP_Error( 'npvc_edit', sprintf( 'Change %1$d: the find text occurs %2$d times in %3$s; it must occur exactly once (include more surrounding text). Read the file with component-file-read.', $n, $count, $path ), array( 'status' => 400 ) );
					}
					$map[ $path ] = str_replace( $find, (string) ( $edit['replace'] ?? '' ), $map[ $path ] );
					$changes[]    = array( 'path' => $path, 'action' => 'modified', 'by' => 'ai', 'reason' => $reason );
					break;
				case 'move':
				case 'copy':
					$to = self::clean_path( (string) ( $edit['to'] ?? '' ) );
					if ( ! $exists ) {
						return new WP_Error( 'npvc_edit', sprintf( 'Change %d: %s does not exist.', $n, $path ), array( 'status' => 400 ) );
					}
					if ( null === $to || array_key_exists( $to, $map ) ) {
						return new WP_Error( 'npvc_edit', sprintf( 'Change %1$d: target "%2$s" is invalid or exists already (delete it first).', $n, (string) ( $edit['to'] ?? '' ) ), array( 'status' => 400 ) );
					}
					if ( self::is_block_json( $to ) && ! array_key_exists( $to, $base ) ) {
						return self::new_block_error( $n, $to );
					}
					$map[ $to ] = $map[ $path ];
					if ( 'move' === $action ) {
						unset( $map[ $path ] );
					}
					$changes[] = array( 'path' => $to, 'action' => 'move' === $action ? 'moved' : 'copied', 'from' => $path, 'by' => 'ai', 'reason' => $reason );
					break;
				case 'delete':
					if ( ! $exists ) {
						return new WP_Error( 'npvc_edit', sprintf( 'Change %d: %s does not exist.', $n, $path ), array( 'status' => 400 ) );
					}
					unset( $map[ $path ] );
					$changes[] = array( 'path' => $path, 'action' => 'deleted', 'by' => 'ai', 'reason' => $reason );
					break;
				default:
					return new WP_Error( 'npvc_edit', sprintf( 'Change %d: unknown action "%s" (write, replace, move, copy, delete).', $n, $action ), array( 'status' => 400 ) );
			}
		}
		return array(
			'map'     => $map,
			'changes' => $changes,
		);
	}

	private static function new_block_error( int $n, string $path ): WP_Error {
		return new WP_Error( 'npvc_edit_new_block', sprintf( 'Change %1$d: %2$s would create a new Gutenberg block. Editor blocks must come from the user\'s upload; you may only adapt existing ones.', $n, $path ), array( 'status' => 403 ) );
	}

	/**
	 * Stand des Users (Upload + nachgereichte Dateien, ohne AI-Anpassungen) und Protokoll der
	 * AI-Änderungen seit dem letzten Wiederherstellen, aus der Versionskette bis $upto (einschließlich).
	 *
	 * @param array<int,array> $chain Zeilen (kind, files, changes) nach id sortiert.
	 * @return array{base: array<string,string>, ai: array<int,array>}
	 */
	public static function base_state( array $chain ): array {
		$base = array();
		$ai   = array();
		foreach ( $chain as $index => $row ) {
			$kind  = (string) $row['kind'];
			$files = self::to_map( (array) $row['files'] );
			if ( 0 === $index || 'restore' === $kind ) {
				$base = $files;
				$ai   = array();
				continue;
			}
			if ( 'upload-add' === $kind ) {
				foreach ( (array) $row['changes'] as $change ) {
					if ( 'user' !== ( $change['by'] ?? '' ) ) {
						continue;
					}
					$path = (string) $change['path'];
					if ( 'deleted' === $change['action'] ) {
						unset( $base[ $path ] );
					} elseif ( array_key_exists( $path, $files ) ) {
						$base[ $path ] = $files[ $path ];
					}
				}
			} elseif ( 'ai-edit' === $kind ) {
				foreach ( (array) $row['changes'] as $change ) {
					$ai[] = $change;
				}
			}
		}
		return array(
			'base' => $base,
			'ai'   => $ai,
		);
	}

	/**
	 * Änderungsliste Stand des Users → Vorschlag, mit Begründungen aus dem AI-Protokoll und Diff.
	 *
	 * @return array<int, array{path:string, action:string, from?:string, by:string, reason:string, aiCreated:bool, diff:string}>
	 */
	public static function changes( array $base, array $final, array $ai_log, int $max_diff_lines = 400 ): array {
		$reasons = array();
		$moved   = array();
		foreach ( $ai_log as $change ) {
			$reasons[ (string) $change['path'] ][] = (string) ( $change['reason'] ?? '' );
			if ( in_array( $change['action'] ?? '', array( 'moved', 'copied' ), true ) && isset( $change['from'] ) ) {
				// Kette verfolgen: a → b → c ergibt c von a.
				$origin                             = $moved[ (string) $change['from'] ]['from'] ?? (string) $change['from'];
				$moved[ (string) $change['path'] ] = array( 'from' => $origin, 'action' => $change['action'] );
			}
		}
		$out   = array();
		$paths = array_unique( array_merge( array_keys( $base ), array_keys( $final ) ) );
		sort( $paths, SORT_STRING );
		$moved_away = array();
		foreach ( $paths as $path ) {
			$in_base  = array_key_exists( $path, $base );
			$in_final = array_key_exists( $path, $final );
			if ( $in_base && $in_final && $base[ $path ] === $final[ $path ] ) {
				continue;
			}
			$reason = implode( ' ', array_unique( array_filter( $reasons[ $path ] ?? array() ) ) );
			if ( ! $in_base && $in_final ) {
				$source = $moved[ $path ] ?? null;
				if ( $source && array_key_exists( $source['from'], $base ) ) {
					if ( 'moved' === $source['action'] && ! array_key_exists( $source['from'], $final ) ) {
						$moved_away[ $source['from'] ] = true;
					}
					$out[] = array(
						'path'      => $path,
						'action'    => 'moved' === $source['action'] && ! array_key_exists( $source['from'], $final ) ? 'moved' : 'copied',
						'from'      => $source['from'],
						'by'        => 'ai',
						'reason'    => $reason,
						'aiCreated' => false,
						'diff'      => self::unified_diff( $base[ $source['from'] ], $final[ $path ], $source['from'], $path, $max_diff_lines ),
					);
				} else {
					$out[] = array(
						'path'      => $path,
						'action'    => 'added',
						'by'        => 'ai',
						'reason'    => $reason,
						'aiCreated' => true,
						'diff'      => self::unified_diff( '', $final[ $path ], '/dev/null', $path, $max_diff_lines ),
					);
				}
			} elseif ( $in_base && ! $in_final ) {
				$out[] = array(
					'path'      => $path,
					'action'    => 'deleted',
					'by'        => 'ai',
					'reason'    => $reason,
					'aiCreated' => false,
					'diff'      => '',
				);
			} else {
				$out[] = array(
					'path'      => $path,
					'action'    => 'modified',
					'by'        => 'ai',
					'reason'    => $reason,
					'aiCreated' => false,
					'diff'      => self::unified_diff( $base[ $path ], $final[ $path ], $path, $path, $max_diff_lines ),
				);
			}
		}
		// Verschobene Dateien nicht zusätzlich als gelöscht zeigen.
		return array_values( array_filter( $out, static fn( $c ) => ! ( 'deleted' === $c['action'] && isset( $moved_away[ $c['path'] ] ) ) ) );
	}

	/** Unified Diff (3 Zeilen Kontext); Binärdateien und sehr große Dateien nur als Hinweis. */
	public static function unified_diff( string $old, string $new, string $old_name, string $new_name, int $max_lines = 400 ): string {
		if ( ! self::is_text( $old ) || ! self::is_text( $new ) ) {
			return '(Binärdatei)';
		}
		$a = '' === $old ? array() : explode( "\n", rtrim( str_replace( "\r\n", "\n", $old ), "\n" ) );
		$b = '' === $new ? array() : explode( "\n", rtrim( str_replace( "\r\n", "\n", $new ), "\n" ) );
		if ( count( $a ) * count( $b ) > 4000000 ) {
			return sprintf( '(Datei zu groß für die Anzeige: %1$d → %2$d Zeilen)', count( $a ), count( $b ) );
		}
		// LCS-Tabelle von hinten (Zeilen sind kurz, Dateien klein: reicht für Pakete).
		$n   = count( $a );
		$m   = count( $b );
		$lcs = array_fill( 0, $n + 1, array_fill( 0, $m + 1, 0 ) );
		for ( $i = $n - 1; $i >= 0; $i-- ) {
			for ( $j = $m - 1; $j >= 0; $j-- ) {
				$lcs[ $i ][ $j ] = $a[ $i ] === $b[ $j ] ? $lcs[ $i + 1 ][ $j + 1 ] + 1 : max( $lcs[ $i + 1 ][ $j ], $lcs[ $i ][ $j + 1 ] );
			}
		}
		$ops = array();
		$i   = 0;
		$j   = 0;
		while ( $i < $n || $j < $m ) {
			if ( $i < $n && $j < $m && $a[ $i ] === $b[ $j ] ) {
				$ops[] = array( ' ', $a[ $i ], $i, $j );
				++$i;
				++$j;
			} elseif ( $i < $n && ( $j >= $m || $lcs[ $i + 1 ][ $j ] >= $lcs[ $i ][ $j + 1 ] ) ) {
				// Löschungen vor Hinzufügungen, wie bei diff -u.
				$ops[] = array( '-', $a[ $i ], $i, $j );
				++$i;
			} else {
				$ops[] = array( '+', $b[ $j ], $i, $j );
				++$j;
			}
		}
		// Hunks mit 3 Zeilen Kontext.
		$context = 3;
		$keep    = array();
		foreach ( $ops as $k => $op ) {
			if ( ' ' !== $op[0] ) {
				for ( $c = max( 0, $k - $context ); $c <= min( count( $ops ) - 1, $k + $context ); $c++ ) {
					$keep[ $c ] = true;
				}
			}
		}
		if ( ! $keep ) {
			return '';
		}
		$lines = array( '--- ' . $old_name, '+++ ' . $new_name );
		$prev  = -2;
		$hunk  = array();
		$flush = static function () use ( &$hunk, &$lines ) {
			if ( ! $hunk ) {
				return;
			}
			$first     = $hunk[0];
			$old_count = count( array_filter( $hunk, static fn( $h ) => '+' !== $h[0] ) );
			$new_count = count( array_filter( $hunk, static fn( $h ) => '-' !== $h[0] ) );
			$lines[]   = sprintf( '@@ -%d,%d +%d,%d @@', $first[2] + 1, $old_count, $first[3] + 1, $new_count );
			foreach ( $hunk as $h ) {
				$lines[] = $h[0] . $h[1];
			}
			$hunk = array();
		};
		ksort( $keep );
		foreach ( array_keys( $keep ) as $k ) {
			if ( $k !== $prev + 1 ) {
				$flush();
			}
			$hunk[] = $ops[ $k ];
			$prev   = $k;
		}
		$flush();
		if ( count( $lines ) > $max_lines ) {
			$lines   = array_slice( $lines, 0, $max_lines );
			$lines[] = '… (gekürzt)';
		}
		return implode( "\n", $lines );
	}
}
