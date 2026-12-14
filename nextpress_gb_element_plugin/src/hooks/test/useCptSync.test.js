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

/**
 * @jest-environment jsdom
 */
import { createRoot } from 'react-dom/client';
import { act } from 'react';
import { useCptSync, __resetCptOwners } from '../useCptSync';

global.IS_REACT_ACT_ENVIRONMENT = true;

/**
 * Minimaler Block-Ersatz: verhält sich wie edit.js der bestehenden Blöcke
 * (createCallback setzt cptId per setAttributes).
 */
function makeHarness() {
	const calls = { create: 0, update: 0 };
	let nextId = 1000;
	const blocks = new Map();

	function Block( { clientId } ) {
		const state = blocks.get( clientId );
		useCptSync( {
			clientId,
			attributes: state.attributes,
			setAttributes: state.setAttributes,
			createCallback: async () => {
				calls.create++;
				const id = nextId++;
				state.setAttributes( { cptId: id } );
			},
			updateCallback: async () => {
				calls.update++;
			},
			debounceDelay: 50,
		} );
		return null;
	}

	const container = document.createElement( 'div' );
	const root = createRoot( container );

	const doRender = () =>
		root.render(
				<>
					{ [ ...blocks.keys() ].map( ( id ) => (
						<Block key={ id } clientId={ id } />
					) ) }
				</>
		);
	let rendering = false;
	const render = async () => {
		await act( async () => {
			rendering = true;
			doRender();
			rendering = false;
		} );
	};

	const addBlock = ( clientId, attributes ) => {
		const state = {
			attributes: { ...attributes },
			setAttributes: ( patch ) => {
				state.attributes = { ...state.attributes, ...patch };
				if ( rendering ) {
					doRender();
				} else {
					act( () => doRender() );
				}
			},
		};
		blocks.set( clientId, state );
	};

	return { calls, blocks, render, addBlock, unmount: () => act( () => root.unmount() ) };
}

const flush = ( ms = 120 ) => act( () => new Promise( ( r ) => setTimeout( r, ms ) ) );

describe( 'useCptSync', () => {
	beforeEach( () => __resetCptOwners() );

	it( 'legt beim Öffnen eines bestehenden Blocks keinen neuen CPT an und schreibt nichts', async () => {
		const h = makeHarness();
		h.addBlock( 'client-a', { cptId: 42, instanceId: 'old-client', value: 10 } );
		await h.render();
		await flush();
		await h.render();
		await flush();
		expect( h.calls.create ).toBe( 0 );
		expect( h.calls.update ).toBe( 0 );
		expect( h.blocks.get( 'client-a' ).attributes.cptId ).toBe( 42 );
		// instanceId wird nicht angefasst → Seite bleibt unverändert
		expect( h.blocks.get( 'client-a' ).attributes.instanceId ).toBe( 'old-client' );
		await h.unmount();
	} );

	it( 'legt für einen neuen Block genau einen CPT an, auch bei vielen Re-Renders', async () => {
		const h = makeHarness();
		h.addBlock( 'client-a', { value: 10 } );
		await h.render();
		await h.render();
		await h.render();
		await flush();
		expect( h.calls.create ).toBe( 1 );
		expect( h.blocks.get( 'client-a' ).attributes.cptId ).toBe( 1000 );
		await h.render();
		await flush();
		expect( h.calls.create ).toBe( 1 );
		expect( h.calls.update ).toBe( 0 );
		await h.unmount();
	} );

	it( 'aktualisiert nach einer echten Änderung (debounced, einmal)', async () => {
		const h = makeHarness();
		h.addBlock( 'client-a', { cptId: 7, value: 10 } );
		await h.render();
		await flush();
		h.blocks.get( 'client-a' ).setAttributes( { value: 11 } );
		h.blocks.get( 'client-a' ).setAttributes( { value: 12 } );
		await flush();
		expect( h.calls.update ).toBe( 1 );
		expect( h.calls.create ).toBe( 0 );
		await h.unmount();
	} );

	it( 'ignoriert reine instanceId-Änderungen', async () => {
		const h = makeHarness();
		h.addBlock( 'client-a', { cptId: 7, instanceId: 'x' } );
		await h.render();
		await flush();
		h.blocks.get( 'client-a' ).setAttributes( { instanceId: 'y' } );
		await flush();
		expect( h.calls.update ).toBe( 0 );
		await h.unmount();
	} );

	it( 'gibt einem kopierten Block (gleiche cptId) einen eigenen CPT', async () => {
		const h = makeHarness();
		h.addBlock( 'client-a', { cptId: 42 } );
		await h.render();
		h.addBlock( 'client-b', { cptId: 42 } );
		await h.render();
		await flush();
		expect( h.calls.create ).toBe( 1 );
		expect( h.blocks.get( 'client-a' ).attributes.cptId ).toBe( 42 );
		expect( h.blocks.get( 'client-b' ).attributes.cptId ).toBe( 1000 );
		await h.unmount();
	} );
} );
