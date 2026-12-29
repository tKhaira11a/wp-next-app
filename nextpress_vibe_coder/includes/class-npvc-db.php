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
 * Eigene Tabellen (ARCHITECTURE §6): Konversationen, Nachrichten, Runs, Changesets, Operationen.
 * Zeiten in UTC (DATETIME), JSON-Spalten als LONGTEXT.
 */
final class NPVC_Db {

	const VERSION = 3;
	const OPTION  = 'npvc_db_version';

	public static function table( string $name ): string {
		global $wpdb;
		return $wpdb->prefix . 'npvc_' . $name;
	}

	public static function now(): string {
		return gmdate( 'Y-m-d H:i:s' );
	}

	public static function maybe_upgrade(): void {
		if ( (int) get_option( self::OPTION, 0 ) >= self::VERSION ) {
			return;
		}
		self::install();
	}

	public static function install(): void {
		global $wpdb;
		require_once ABSPATH . 'wp-admin/includes/upgrade.php';
		$charset = $wpdb->get_charset_collate();

		$c   = self::table( 'conversations' );
		$m   = self::table( 'messages' );
		$r   = self::table( 'runs' );
		$cs  = self::table( 'changesets' );
		$ops = self::table( 'changeset_ops' );
		$src = self::table( 'component_sources' );
		$job = self::table( 'build_jobs' );

		// dbDelta verlangt zwei Leerzeichen nach PRIMARY KEY und je eine Spalte pro Zeile.
		dbDelta(
			"CREATE TABLE $c (
  id bigint(20) unsigned NOT NULL AUTO_INCREMENT,
  user_id bigint(20) unsigned NOT NULL,
  title varchar(200) NOT NULL DEFAULT '',
  status varchar(20) NOT NULL DEFAULT 'active',
  created_at datetime NOT NULL,
  updated_at datetime NOT NULL,
  PRIMARY KEY  (id),
  KEY user_status (user_id,status)
) $charset;
CREATE TABLE $m (
  id bigint(20) unsigned NOT NULL AUTO_INCREMENT,
  conversation_id bigint(20) unsigned NOT NULL,
  run_id bigint(20) unsigned DEFAULT NULL,
  role varchar(20) NOT NULL,
  content longtext NOT NULL,
  created_at datetime NOT NULL,
  PRIMARY KEY  (id),
  KEY conversation_id (conversation_id)
) $charset;
CREATE TABLE $r (
  id bigint(20) unsigned NOT NULL AUTO_INCREMENT,
  conversation_id bigint(20) unsigned NOT NULL,
  user_id bigint(20) unsigned NOT NULL,
  status varchar(20) NOT NULL DEFAULT 'queued',
  provider varchar(40) NOT NULL DEFAULT '',
  model varchar(200) NOT NULL DEFAULT '',
  rounds int(10) unsigned NOT NULL DEFAULT 0,
  tokens_in bigint(20) unsigned NOT NULL DEFAULT 0,
  tokens_out bigint(20) unsigned NOT NULL DEFAULT 0,
  error_code varchar(60) NOT NULL DEFAULT '',
  error_message text NULL,
  token_jti varchar(64) NOT NULL DEFAULT '',
  started_at datetime NOT NULL,
  ended_at datetime DEFAULT NULL,
  PRIMARY KEY  (id),
  KEY conversation_id (conversation_id),
  KEY user_started (user_id,started_at)
) $charset;
CREATE TABLE $cs (
  id bigint(20) unsigned NOT NULL AUTO_INCREMENT,
  conversation_id bigint(20) unsigned NOT NULL,
  user_id bigint(20) unsigned NOT NULL,
  kind varchar(20) NOT NULL DEFAULT 'content',
  status varchar(20) NOT NULL DEFAULT 'draft',
  summary longtext NULL,
  error_message text NULL,
  preview_token_hash varchar(64) NOT NULL DEFAULT '',
  preview_expires_at datetime DEFAULT NULL,
  created_at datetime NOT NULL,
  applied_at datetime DEFAULT NULL,
  applied_by bigint(20) unsigned DEFAULT NULL,
  reverted_at datetime DEFAULT NULL,
  reverted_by bigint(20) unsigned DEFAULT NULL,
  PRIMARY KEY  (id),
  KEY conversation_status (conversation_id,status),
  KEY status (status)
) $charset;
CREATE TABLE $ops (
  id bigint(20) unsigned NOT NULL AUTO_INCREMENT,
  changeset_id bigint(20) unsigned NOT NULL,
  seq int(10) unsigned NOT NULL DEFAULT 0,
  op varchar(40) NOT NULL,
  target_type varchar(40) NOT NULL DEFAULT '',
  target_id bigint(20) unsigned DEFAULT NULL,
  draft_refs longtext NULL,
  before_state longtext NULL,
  after_state longtext NULL,
  before_revision_id bigint(20) unsigned DEFAULT NULL,
  after_revision_id bigint(20) unsigned DEFAULT NULL,
  status varchar(20) NOT NULL DEFAULT 'pending',
  PRIMARY KEY  (id),
  KEY changeset_id (changeset_id),
  KEY target (target_type,target_id)
) $charset;
CREATE TABLE $src (
  id bigint(20) unsigned NOT NULL AUTO_INCREMENT,
  user_id bigint(20) unsigned NOT NULL,
  conversation_id bigint(20) unsigned NOT NULL,
  kind varchar(20) NOT NULL DEFAULT 'upload',
  name varchar(200) NOT NULL DEFAULT '',
  files longtext NOT NULL,
  analysis longtext NULL,
  parent_id bigint(20) unsigned DEFAULT NULL,
  origin_id bigint(20) unsigned NOT NULL DEFAULT 0,
  revision int(10) unsigned NOT NULL DEFAULT 1,
  changes longtext NULL,
  created_at datetime NOT NULL,
  PRIMARY KEY  (id),
  KEY conversation_id (conversation_id),
  KEY origin_id (origin_id)
) $charset;
CREATE TABLE $job (
  id bigint(20) unsigned NOT NULL AUTO_INCREMENT,
  changeset_id bigint(20) unsigned DEFAULT NULL,
  kind varchar(20) NOT NULL DEFAULT 'deploy',
  status varchar(20) NOT NULL DEFAULT 'queued',
  step varchar(40) NOT NULL DEFAULT '',
  message text NULL,
  log longtext NULL,
  payload longtext NULL,
  result longtext NULL,
  created_by bigint(20) unsigned NOT NULL DEFAULT 0,
  created_at datetime NOT NULL,
  started_at datetime DEFAULT NULL,
  ended_at datetime DEFAULT NULL,
  PRIMARY KEY  (id),
  KEY status (status),
  KEY changeset_id (changeset_id)
) $charset;"
		);
		update_option( self::OPTION, self::VERSION, false );
	}

	public static function uninstall(): void {
		global $wpdb;
		foreach ( array( 'conversations', 'messages', 'runs', 'changesets', 'changeset_ops', 'component_sources', 'build_jobs' ) as $name ) {
			$wpdb->query( 'DROP TABLE IF EXISTS ' . self::table( $name ) ); // phpcs:ignore WordPress.DB.PreparedSQL.NotPrepared
		}
		delete_option( self::OPTION );
	}

	/** JSON für LONGTEXT-Spalten (Unicode lesbar, Slashes unverändert). */
	public static function encode( $value ): string {
		return (string) wp_json_encode( $value, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES );
	}

	/** @return mixed */
	public static function decode( ?string $json ) {
		if ( null === $json || '' === $json ) {
			return null;
		}
		return json_decode( $json, true );
	}
}
