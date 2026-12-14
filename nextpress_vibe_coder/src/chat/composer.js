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
import { __ } from '@wordpress/i18n';
import { api, errorText } from './api';

const MAX_IMAGES = 4;
const MAX_BYTES = 10 * 1024 * 1024;

/** Eingabe mit Bild-Upload (Mediathek des Users). Enter sendet, Shift+Enter = neue Zeile. */
export function Composer( { disabled, running, onSend, onCancel } ) {
	const [ text, setText ] = useState( '' );
	const [ images, setImages ] = useState( [] );
	const [ uploading, setUploading ] = useState( 0 );
	const [ error, setError ] = useState( '' );
	const fileRef = useRef();

	const upload = async ( files ) => {
		setError( '' );
		const list = Array.from( files ).filter( ( f ) => /^image\/(jpeg|png|gif|webp)$/.test( f.type ) );
		if ( list.length !== files.length ) {
			setError( __( 'Nur Bilder (JPG, PNG, GIF, WebP) sind möglich.', 'nextpress-vibe-coder' ) );
		}
		for ( const file of list.slice( 0, MAX_IMAGES - images.length ) ) {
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

	const send = async () => {
		if ( ! text.trim() || disabled || uploading ) {
			return;
		}
		const ok = await onSend( text.trim(), images.map( ( i ) => i.id ) );
		if ( ok ) {
			setText( '' );
			setImages( [] );
		}
	};

	return (
		<div
			className="npvc-composer"
			onDragOver={ ( e ) => e.preventDefault() }
			onDrop={ ( e ) => {
				e.preventDefault();
				if ( e.dataTransfer.files.length ) {
					upload( e.dataTransfer.files );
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
			{ error && <div className="npvc-composer__error">{ error }</div> }
			<textarea
				className="npvc-composer__input"
				rows={ 3 }
				value={ text }
				placeholder={ __( 'Was soll ich an der Website ändern?', 'nextpress-vibe-coder' ) }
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
				{ running ? (
					<Button variant="secondary" onClick={ onCancel }>
						{ __( 'Stopp', 'nextpress-vibe-coder' ) }
					</Button>
				) : (
					<Button variant="primary" disabled={ disabled || ! text.trim() || uploading > 0 } onClick={ send }>
						{ __( 'Senden', 'nextpress-vibe-coder' ) }
					</Button>
				) }
			</div>
		</div>
	);
}
