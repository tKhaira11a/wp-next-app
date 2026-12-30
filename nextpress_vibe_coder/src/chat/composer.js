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

import { Button } from '@wordpress/components';
import { useRef, useState } from '@wordpress/element';
import { __, _n, sprintf } from '@wordpress/i18n';
import { api, errorText } from './api';

const MAX_IMAGES = 4;
const MAX_BYTES = 10 * 1024 * 1024;
const MAX_SOURCES = 3;
const MAX_SOURCE_BYTES = 5 * 1024 * 1024;
const SOURCE_ACCEPT = '.tsx,.ts,.jsx,.js,.css,.scss,.json,.svg,.png,.jpg,.jpeg,.webp,.gif,.woff2,.zip';

/**
 * Eingabe mit Bild-Upload (Mediathek des Users) und, mit Recht „Komponenten“, Upload von
 * Komponenten-Code (.tsx/.zip). Enter sendet, Shift+Enter = neue Zeile.
 */
export function Composer( { disabled, running, onSend, onCancel, components, ensureConversation, onPackage } ) {
	const [ text, setText ] = useState( '' );
	const [ images, setImages ] = useState( [] );
	const [ sources, setSources ] = useState( [] );
	const [ uploading, setUploading ] = useState( 0 );
	const [ error, setError ] = useState( '' );
	const fileRef = useRef();
	const sourceRef = useRef();

	const uploadSource = async ( files ) => {
		setError( '' );
		const list = Array.from( files );
		const size = list.reduce( ( sum, f ) => sum + f.size, 0 );
		if ( size > MAX_SOURCE_BYTES ) {
			setError( __( 'Komponenten-Dateien dürfen zusammen höchstens 5 MB groß sein.', 'nextpress-vibe-coder' ) );
			return;
		}
		setUploading( ( n ) => n + 1 );
		let id = null;
		try {
			id = await ensureConversation();
			const source = await api.uploadComponent( id, list );
			if ( source.package ) {
				// Komponenten-Paket: geprüft und direkt als Änderung vorgeschlagen (Karte im Verlauf).
				onPackage?.( id );
			} else {
				setSources( ( current ) => [ ...current, source ] );
			}
		} catch ( e ) {
			setError( errorText( e, __( 'Upload fehlgeschlagen.', 'nextpress-vibe-coder' ) ) );
			if ( e?.code === 'npvc_package_invalid' && id ) {
				onPackage?.( id ); // Fehlerliste steht im Verlauf
			}
		}
		setUploading( ( n ) => n - 1 );
	};

	const isSourceFile = ( file ) => /\.(tsx|jsx|zip)$/i.test( file.name );
	const dropFiles = ( files ) => {
		const list = Array.from( files );
		if ( components && list.some( isSourceFile ) ) {
			uploadSource( list );
		} else {
			upload( list );
		}
	};

	const upload = async ( files ) => {
		setError( '' );
		const list = Array.from( files ).filter( ( f ) => /^image\/(jpeg|png|gif|webp)$/.test( f.type ) );
		if ( list.length !== files.length ) {
			setError( __( 'Nur Bilder (JPG, PNG, GIF, WebP) sind möglich.', 'nextpress-vibe-coder' ) );
		}
		for ( const original of list.slice( 0, MAX_IMAGES - images.length ) ) {
			const file = await shrinkImage( original );
			if ( file.size > MAX_BYTES ) {
				setError( __( 'Ein Bild ist größer als 10 MB.', 'nextpress-vibe-coder' ) );
				continue;
			}
			setUploading( ( n ) => n + 1 );
			try {
				const media = await api.uploadImage( file );
				const thumb = media.media_details?.sizes?.thumbnail?.source_url || media.source_url;
				setImages( ( current ) => [ ...current, { id: media.id, url: thumb } ] );
			} catch ( e ) {
				setError( errorText( e, __( 'Upload fehlgeschlagen.', 'nextpress-vibe-coder' ) ) );
			}
			setUploading( ( n ) => n - 1 );
		}
	};

	const canSend = ( text.trim() || sources.length > 0 ) && ! disabled && ! uploading;
	const send = async () => {
		if ( ! canSend ) {
			return;
		}
		const message = text.trim() || __( 'Bitte stelle diese Komponente als Block bereit.', 'nextpress-vibe-coder' );
		const ok = await onSend( message, images.map( ( i ) => i.id ), sources.map( ( s ) => s.sourceId ) );
		if ( ok ) {
			setText( '' );
			setImages( [] );
			setSources( [] );
		}
	};

	return (
		<div
			className="npvc-composer"
			onDragOver={ ( e ) => e.preventDefault() }
			onDrop={ ( e ) => {
				e.preventDefault();
				if ( e.dataTransfer.files.length ) {
					dropFiles( e.dataTransfer.files );
				}
			} }
		>
			{ ( images.length > 0 || uploading > 0 ) && (
				<div className="npvc-composer__images">
					{ images.map( ( image ) => (
						<span key={ image.id } className="npvc-composer__thumb">
							<img src={ image.url } alt="" />
							<button
								type="button"
								className="npvc-composer__remove"
								aria-label={ __( 'Bild entfernen', 'nextpress-vibe-coder' ) }
								onClick={ () => setImages( images.filter( ( i ) => i.id !== image.id ) ) }
							>
								×
							</button>
						</span>
					) ) }
					{ uploading > 0 && <span className="npvc-composer__uploading">{ __( 'Lädt hoch …', 'nextpress-vibe-coder' ) }</span> }
				</div>
			) }
			{ sources.length > 0 && (
				<ul className="npvc-composer__sources">
					{ sources.map( ( source ) => (
						<li key={ source.sourceId } className={ `npvc-source${ source.analysis && ! source.analysis.ok ? ' npvc-source--problem' : '' }` }>
							<span className="npvc-source__name">
								{ source.analysis?.component || source.name }
								<span className="npvc-source__files">
									{ /* translators: %d: Anzahl Dateien */ sprintf( _n( '%d Datei', '%d Dateien', source.files.length, 'nextpress-vibe-coder' ), source.files.length ) }
								</span>
							</span>
							{ source.analysis && ! source.analysis.ok && (
								<span className="npvc-source__problem">
									{ source.analysis.problems[ 0 ] || __( 'Keine Komponente gefunden.', 'nextpress-vibe-coder' ) }
									{ source.analysis.problems.length > 1 &&
										/* translators: %d: weitere Probleme */ ` ${ sprintf( __( '(+%d weitere)', 'nextpress-vibe-coder' ), source.analysis.problems.length - 1 ) }` }
								</span>
							) }
							<button
								type="button"
								className="npvc-composer__remove"
								aria-label={ __( 'Komponente entfernen', 'nextpress-vibe-coder' ) }
								onClick={ () => setSources( sources.filter( ( s ) => s.sourceId !== source.sourceId ) ) }
							>
								×
							</button>
						</li>
					) ) }
				</ul>
			) }
			{ error && <div className="npvc-composer__error">{ error }</div> }
			<textarea
				className="npvc-composer__input"
				rows={ 3 }
				value={ text }
				placeholder={
					sources.length
						? __( 'Optional: Hinweise zur Komponente (Name, wofür sie gedacht ist) …', 'nextpress-vibe-coder' )
						: __( 'Was soll ich an der Website ändern?', 'nextpress-vibe-coder' )
				}
				onChange={ ( e ) => setText( e.target.value ) }
				onPaste={ ( e ) => {
					if ( e.clipboardData.files.length ) {
						e.preventDefault();
						upload( e.clipboardData.files );
					}
				} }
				onKeyDown={ ( e ) => {
					if ( e.key === 'Enter' && ! e.shiftKey && ! e.nativeEvent.isComposing ) {
						e.preventDefault();
						send();
					}
				} }
			/>
			<div className="npvc-composer__bar">
				<input
					ref={ fileRef }
					type="file"
					accept="image/jpeg,image/png,image/gif,image/webp"
					multiple
					hidden
					onChange={ ( e ) => {
						upload( e.target.files );
						e.target.value = '';
					} }
				/>
				<Button variant="tertiary" icon="format-image" disabled={ images.length >= MAX_IMAGES } onClick={ () => fileRef.current.click() }>
					{ __( 'Bild', 'nextpress-vibe-coder' ) }
				</Button>
				{ components && (
					<>
						<input
							ref={ sourceRef }
							type="file"
							accept={ SOURCE_ACCEPT }
							multiple
							hidden
							onChange={ ( e ) => {
								uploadSource( e.target.files );
								e.target.value = '';
							} }
						/>
						<Button
							variant="tertiary"
							icon="media-code"
							disabled={ sources.length >= MAX_SOURCES || disabled }
							onClick={ () => sourceRef.current.click() }
							label={ __( 'React-Komponente hochladen (.tsx oder .zip)', 'nextpress-vibe-coder' ) }
							showTooltip
						>
							{ __( 'Komponente', 'nextpress-vibe-coder' ) }
						</Button>
					</>
				) }
				{ running ? (
					<Button variant="secondary" onClick={ onCancel }>
						{ __( 'Stopp', 'nextpress-vibe-coder' ) }
					</Button>
				) : (
					<Button variant="primary" disabled={ ! canSend } onClick={ send }>
						{ __( 'Senden', 'nextpress-vibe-coder' ) }
					</Button>
				) }
			</div>
		</div>
	);
}

/** Längste Kante für Bilder an die AI: größere Bilder kosten nur Tokens, das Modell skaliert sie ohnehin herunter. */
const MAX_EDGE = 1568;

/**
 * Verkleinert ein Bild im Browser auf höchstens MAX_EDGE px Kantenlänge. GIFs (Animation) und
 * Bilder, die schon klein genug sind oder sich nicht dekodieren lassen, bleiben unverändert.
 *
 * @param {File} file Bild aus dem Dateidialog oder der Zwischenablage.
 * @return {Promise<File>} Verkleinertes oder ursprüngliches Bild.
 */
async function shrinkImage( file ) {
	if ( file.type === 'image/gif' || typeof createImageBitmap !== 'function' ) {
		return file;
	}
	let bitmap;
	try {
		bitmap = await createImageBitmap( file );
	} catch ( e ) {
		return file;
	}
	const scale = MAX_EDGE / Math.max( bitmap.width, bitmap.height );
	if ( scale >= 1 ) {
		bitmap.close();
		return file;
	}
	const canvas = document.createElement( 'canvas' );
	canvas.width = Math.round( bitmap.width * scale );
	canvas.height = Math.round( bitmap.height * scale );
	canvas.getContext( '2d' ).drawImage( bitmap, 0, 0, canvas.width, canvas.height );
	bitmap.close();
	const blob = await new Promise( ( resolve ) => canvas.toBlob( resolve, file.type, 0.9 ) );
	if ( ! blob || blob.size >= file.size ) {
		return file;
	}
	return new File( [ blob ], file.name, { type: blob.type, lastModified: file.lastModified } );
}
