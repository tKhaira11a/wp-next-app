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

import { __ } from '@wordpress/i18n';
import { InspectorControls, MediaUpload, MediaUploadCheck, PlainText, useBlockProps } from '@wordpress/block-editor';
import { Button, PanelBody, SelectControl, TextControl } from '@wordpress/components';
import { useDispatch } from '@wordpress/data';
import { useCptSync } from '@nextpress/editor';
import anfuehrung from './anfuehrung.svg';

const TEXTDOMAIN = 'zitat-karte';

export default function Edit( { attributes, setAttributes, clientId } ) {
	const { cptId, zitatText, zitatAutor, zitatRolle, autorBild, akzent } = attributes;
	const { saveEntityRecord } = useDispatch( 'core' );

	const meta = () => ( {
		attributes: JSON.stringify( attributes ),
		zitat_text: zitatText || '',
		zitat_autor: zitatAutor || '',
		zitat_rolle: zitatRolle || '',
		autor_bild: autorBild || '',
		akzent: akzent || 'primary',
	} );

	useCptSync( {
		clientId,
		attributes,
		createCallback: async () => {
			const post = await saveEntityRecord( 'postType', 'zitat_karte', {
				title: `zitat-karte-${ clientId }`,
				status: 'publish',
				meta: meta(),
			} );
			if ( post?.id ) {
				setAttributes( { cptId: post.id } );
			}
		},
		updateCallback: async () => {
			if ( cptId ) {
				await saveEntityRecord( 'postType', 'zitat_karte', { id: cptId, meta: meta() } );
			}
		},
	} );

	const blockProps = useBlockProps( { className: `np-zitat-karte-editor np-zitat-karte-editor--${ akzent === 'muted' ? 'muted' : 'primary' }` } );

	return (
		<figure { ...blockProps }>
			<InspectorControls>
				<PanelBody title={ __( 'Darstellung', TEXTDOMAIN ) }>
					<SelectControl
						label={ __( 'Akzent', TEXTDOMAIN ) }
						value={ akzent }
						options={ [
							{ value: 'primary', label: __( 'Primärfarbe', TEXTDOMAIN ) },
							{ value: 'muted', label: __( 'Dezent', TEXTDOMAIN ) },
						] }
						onChange={ ( value ) => setAttributes( { akzent: value } ) }
					/>
				</PanelBody>
				<PanelBody title={ __( 'Porträt', TEXTDOMAIN ) }>
					<MediaUploadCheck>
						<MediaUpload
							allowedTypes={ [ 'image' ] }
							onSelect={ ( media ) => setAttributes( { autorBild: media?.url || '' } ) }
							render={ ( { open } ) => (
								<Button variant="secondary" onClick={ open }>
									{ autorBild ? __( 'Bild ändern', TEXTDOMAIN ) : __( 'Bild wählen', TEXTDOMAIN ) }
								</Button>
							) }
						/>
					</MediaUploadCheck>
					{ autorBild && (
						<Button variant="link" isDestructive onClick={ () => setAttributes( { autorBild: '' } ) }>
							{ __( 'Bild entfernen', TEXTDOMAIN ) }
						</Button>
					) }
				</PanelBody>
			</InspectorControls>
			<img className="np-zitat-karte-editor__zeichen" src={ anfuehrung } alt="" />
			<PlainText
				className="np-zitat-karte-editor__text"
				value={ zitatText }
				placeholder={ __( 'Zitat eingeben …', TEXTDOMAIN ) }
				onChange={ ( value ) => setAttributes( { zitatText: value } ) }
			/>
			<figcaption className="np-zitat-karte-editor__autor">
				{ autorBild && <img className="np-zitat-karte-editor__bild" src={ autorBild } alt="" /> }
				<TextControl label={ __( 'Autor/in', TEXTDOMAIN ) } value={ zitatAutor } onChange={ ( value ) => setAttributes( { zitatAutor: value } ) } />
				<TextControl label={ __( 'Rolle oder Firma', TEXTDOMAIN ) } value={ zitatRolle } onChange={ ( value ) => setAttributes( { zitatRolle: value } ) } />
			</figcaption>
			{ ! cptId && <span className="np-zitat-karte-editor__status">{ __( 'wird angelegt …', TEXTDOMAIN ) }</span> }
		</figure>
	);
}
