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

import { __, sprintf } from '@wordpress/i18n';
import {
	InnerBlocks,
	InspectorControls,
	MediaUpload,
	MediaUploadCheck,
	useBlockProps,
	store as blockEditorStore,
} from '@wordpress/block-editor';
import {
	Button,
	ColorPalette,
	PanelBody,
	RangeControl,
	SelectControl,
	TextControl,
	TextareaControl,
	ToggleControl,
} from '@wordpress/components';
import { useDispatch, useSelect } from '@wordpress/data';
import { useMemo, useRef } from '@wordpress/element';
import { getSaveContent } from '@wordpress/blocks';
import { v4 as uuidv4 } from 'uuid';
import { useCptSync } from '../hooks/useCptSync';
import { buildMeta, fieldAttribute, fieldValue } from './meta';
import './editor.scss';

const TEXTDOMAIN = 'nextpress-gb-components';

/** Gespeichertes HTML eines Blocks (ohne eigene Kommentar-Delimiter). */
const saveContentOf = ( block ) => {
	try {
		return getSaveContent( block.name, block.attributes, block.innerBlocks );
	} catch ( e ) {
		return '';
	}
};

function FieldControl( { field, value, onChange, innerBlockCount } ) {
	const control =
		field.control ||
		{
			string: 'text',
			text: 'textarea',
			richtext: 'textarea',
			number: 'number',
			boolean: 'toggle',
			url: 'url',
			media: 'media',
			enum: 'select',
			color: 'color',
		}[ field.type ] ||
		'text';

	switch ( control ) {
		case 'textarea':
		case 'richtext':
			return (
				<TextareaControl
					__nextHasNoMarginBottom
					label={ field.label }
					help={ field.help }
					value={ value ?? '' }
					onChange={ onChange }
				/>
			);
		case 'number':
			return (
				<TextControl
					__nextHasNoMarginBottom
					__next40pxDefaultSize
					type="number"
					label={ field.label }
					help={ field.help }
					value={ value ?? '' }
					min={ field.min }
					max={ field.max }
					step={ field.step }
					onChange={ ( v ) => onChange( v === '' ? undefined : Number( v ) ) }
				/>
			);
		case 'range': {
			// Index-Felder (z. B. "erster Slide") an die Anzahl der Kinder koppeln.
			const max = field.max ?? Math.max( 0, innerBlockCount - 1 );
			return (
				<RangeControl
					__nextHasNoMarginBottom
					__next40pxDefaultSize
					label={ field.label }
					help={ field.help }
					value={ value ?? field.default ?? 0 }
					min={ field.min ?? 0 }
					max={ max }
					step={ field.step ?? 1 }
					onChange={ onChange }
				/>
			);
		}
		case 'toggle':
			return (
				<ToggleControl
					__nextHasNoMarginBottom
					label={ field.label }
					help={ field.help }
					checked={ !! value }
					onChange={ onChange }
				/>
			);
		case 'select':
			return (
				<SelectControl
					__nextHasNoMarginBottom
					__next40pxDefaultSize
					label={ field.label }
					help={ field.help }
					value={ value ?? '' }
					options={ field.options || [] }
					onChange={ onChange }
				/>
			);
		case 'color':
			return (
				<div className="np-manifest-block__control">
					<p className="np-manifest-block__control-label">{ field.label }</p>
					<ColorPalette value={ value } onChange={ onChange } clearable />
				</div>
			);
		case 'media':
			return (
				<div className="np-manifest-block__control">
					<p className="np-manifest-block__control-label">{ field.label }</p>
					{ value && (
						<img className="np-manifest-block__media-preview" src={ value } alt="" />
					) }
					<MediaUploadCheck>
						<MediaUpload
							allowedTypes={ [ 'image' ] }
							onSelect={ ( media ) => onChange( media.url ) }
							render={ ( { open } ) => (
								<Button variant="secondary" onClick={ open }>
									{ value
										? __( 'Bild ändern', TEXTDOMAIN )
										: __( 'Bild wählen', TEXTDOMAIN ) }
								</Button>
							) }
						/>
					</MediaUploadCheck>
					{ value && (
						<Button variant="link" isDestructive onClick={ () => onChange( '' ) }>
							{ __( 'Entfernen', TEXTDOMAIN ) }
						</Button>
					) }
				</div>
			);
		case 'url':
			return (
				<TextControl
					__nextHasNoMarginBottom
					__next40pxDefaultSize
					type="url"
					label={ field.label }
					help={ field.help }
					value={ value ?? '' }
					onChange={ onChange }
				/>
			);
		default:
			return (
				<TextControl
					__nextHasNoMarginBottom
					__next40pxDefaultSize
					label={ field.label }
					help={ field.help }
					value={ value ?? '' }
					onChange={ onChange }
				/>
			);
	}
}

function FieldPreview( { manifest, attributes } ) {
	const names = manifest.editor?.previewFields;
	const fields = ( manifest.fields || [] ).filter( ( f ) =>
		names ? names.includes( fieldAttribute( f ) ) || names.includes( f.key ) : true
	);
	if ( ! fields.length ) {
		return null;
	}
	return (
		<dl className="np-manifest-block__preview">
			{ fields.map( ( field ) => {
				const value = fieldValue( field, attributes );
				if ( value === undefined || value === '' ) {
					return null;
				}
				return (
					<div className="np-manifest-block__preview-row" key={ field.key }>
						<dt className="np-manifest-block__preview-label">{ field.label }</dt>
						<dd className="np-manifest-block__preview-value">
							{ field.type === 'media' ? (
								<img className="np-manifest-block__media-preview" src={ value } alt="" />
							) : (
								String( value )
							) }
						</dd>
					</div>
				);
			} ) }
		</dl>
	);
}

/**
 * Generische edit()-Komponente für Manifest-Blöcke:
 * Felder in der Seitenleiste, Vorschau im Canvas, Kinder/InnerBlocks,
 * CPT-Synchronisation über useCptSync.
 *
 * @param {Object} manifest
 */
export const createEdit = ( manifest ) =>
	function Edit( { attributes, setAttributes, clientId } ) {
		const { cptId, style } = attributes;
		const blockProps = useBlockProps( { className: 'np-manifest-block' } );
		const { saveEntityRecord } = useDispatch( 'core' );
		const uuid = useRef( uuidv4() ).current;

		const innerBlocks = useSelect(
			( select ) => select( blockEditorStore ).getBlock( clientId )?.innerBlocks || [],
			[ clientId ]
		);

		const meta = () => buildMeta( manifest, attributes, innerBlocks, saveContentOf );

		const createCptEntry = async () => {
			const post = await saveEntityRecord( 'postType', manifest.cpt.slug, {
				title: `$-${ manifest.slug }-${ uuid }`,
				status: 'publish',
				meta: meta(),
			} );
			if ( post && post.id ) {
				setAttributes( { cptId: post.id } );
			}
		};

		const updateCptEntry = async () => {
			if ( ! cptId ) {
				return;
			}
			await saveEntityRecord( 'postType', manifest.cpt.slug, { id: cptId, meta: meta() } );
		};

		useCptSync( {
			clientId,
			attributes,
			externalDependencies: [ innerBlocks ],
			createCallback: createCptEntry,
			updateCallback: updateCptEntry,
		} );

		const template = useMemo( () => {
			if ( ! manifest.children ) {
				return undefined;
			}
			return Array.from( { length: Math.max( 1, manifest.children.min || 0 ) }, () => [
				manifest.children.block,
			] );
		}, [] );

		return (
			<>
				<InspectorControls>
					<PanelBody title={ __( 'Inhalt', TEXTDOMAIN ) }>
						{ ( manifest.fields || [] ).map( ( field ) => (
							<FieldControl
								key={ field.key }
								field={ field }
								value={ fieldValue( field, attributes ) }
								innerBlockCount={ innerBlocks.length }
								onChange={ ( value ) => setAttributes( { [ fieldAttribute( field ) ]: value } ) }
							/>
						) ) }
					</PanelBody>
					<PanelBody title={ __( 'Erweitert', TEXTDOMAIN ) } initialOpen={ false }>
						<TextareaControl
							__nextHasNoMarginBottom
							label={ __( 'Zusätzliches CSS für das Element (ohne Selektoren)', TEXTDOMAIN ) }
							value={ style?.css ?? '' }
							onChange={ ( css ) => setAttributes( { style: { ...( style || {} ), css } } ) }
						/>
					</PanelBody>
				</InspectorControls>
				<div { ...blockProps }>
					<div className="np-manifest-block__header">
						<span className="np-manifest-block__title">{ manifest.displayName }</span>
						{ ! cptId && (
							<span className="np-manifest-block__status">
								{ __( 'wird angelegt …', TEXTDOMAIN ) }
							</span>
						) }
					</div>
					<FieldPreview manifest={ manifest } attributes={ attributes } />
					{ manifest.children && (
						<div className="np-manifest-block__children">
							<InnerBlocks
								allowedBlocks={ [ manifest.children.block ] }
								template={ template }
								templateLock={ false }
								orientation="horizontal"
								renderAppender={ () => <InnerBlocks.ButtonBlockAppender /> }
							/>
						</div>
					) }
					{ manifest.innerContent && (
						<div className="np-manifest-block__content">
							<InnerBlocks
								allowedBlocks={ manifest.innerContent.allowedBlocks ?? undefined }
								templateLock={ false }
							/>
						</div>
					) }
					{ ! manifest.fields?.length && ! manifest.children && ! manifest.innerContent && (
						<p className="np-manifest-block__empty">
							{ sprintf(
								/* translators: %s: Name der Komponente */
								__( '%s hat keine Einstellungen.', TEXTDOMAIN ),
								manifest.displayName
							) }
						</p>
					) }
				</div>
			</>
		);
	};
