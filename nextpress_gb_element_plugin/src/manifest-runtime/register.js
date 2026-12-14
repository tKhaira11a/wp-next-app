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

import { registerBlockType } from '@wordpress/blocks';
import { createEdit } from './edit';
import { createSave } from './save';
import iconImage from '../../assets/block-icon.png';

/**
 * Registriert einen Manifest-Block. Aufgerufen aus dem generierten index.js.
 *
 * @param {Object} metadata block.json
 * @param {Object} manifest component.manifest.json
 */
export const registerManifestBlock = ( metadata, manifest ) => {
	const labelAttribute = manifest.editor?.labelField;
	registerBlockType( metadata.name, {
		icon: <img src={ iconImage ?? undefined } alt="" width="24" height="24" />,
		...( labelAttribute && {
			__experimentalLabel: ( attributes ) => attributes[ labelAttribute ] || manifest.displayName,
		} ),
		edit: createEdit( manifest ),
		save: createSave( manifest ),
	} );
};
