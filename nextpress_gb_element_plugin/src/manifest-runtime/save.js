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


import { InnerBlocks } from '@wordpress/block-editor';
import { hasInnerBlocks, tokenClose, tokenOpen } from './meta';

/**
 * save() eines Manifest-Blocks. Erzeugt exakt das Markup der bisherigen,
 * handgeschriebenen save.js-Varianten:
 *  - plain:   [$Name:id]  (+ InnerBlocks.Content)
 *  - wrapped: [$Name:id/]<div>InnerBlocks.Content</div>[/Name:id]
 *
 * @param {Object} manifest
 */
export const createSave = ( manifest ) => {
	if ( manifest.token.style === 'wrapped' ) {
		return function save( { attributes } ) {
			const { cptId } = attributes;
			return (
				<>
					{ tokenOpen( manifest, cptId ) }
					<div>
						<InnerBlocks.Content />
					</div>
					{ tokenClose( manifest, cptId ) }
				</>
			);
		};
	}
	const inner = hasInnerBlocks( manifest );
	return function save( { attributes } ) {
		const { cptId } = attributes;
		return (
			<>
				{ tokenOpen( manifest, cptId ) }
				{ inner && <InnerBlocks.Content /> }
			</>
		);
	};
};
