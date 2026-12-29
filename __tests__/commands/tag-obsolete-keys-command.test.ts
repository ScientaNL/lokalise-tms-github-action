import { afterEach, beforeEach, expect, jest, test } from '@jest/globals';
import { mkdtemp, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { TagObsoleteKeysCommand } from '../../src/commands/tag-obsolete-keys-command.js';
import { Configuration } from '../../src/lib/configuration/configuration.js';
import { TMSClient } from '../../src/lib/lokalise-api/tms-client.js';

const mockList = jest.fn<(params: unknown) => Promise<unknown>>();
const mockBulkUpdate = jest.fn<(body: { keys: unknown[] }, params: unknown) => Promise<unknown>>();

jest.mock('@lokalise/node-api', () => ({
	LokaliseApi: class {
		public keys(): unknown {
			return {list: mockList, bulk_update: mockBulkUpdate};
		}
	},
}));

let directory: string;

beforeEach(async () => {
	directory = await mkdtemp(join(tmpdir(), 'tag-obsolete-keys-'));
	mockBulkUpdate.mockResolvedValue({items: [], errors: []});
});

afterEach(async () => {
	await rm(directory, {recursive: true});
});

function lokaliseKey(id: number, term: string, tags: string[], isArchived: boolean): Record<string, unknown> {
	return {
		key_id: id,
		key_name: {web: term},
		platforms: ['web'],
		description: '',
		context: '',
		tags,
		is_archived: isArchived,
		custom_attributes: JSON.stringify({originalId: term}),
	};
}

async function runCommand(terms: string[], lokaliseKeys: Record<string, unknown>[]): Promise<void> {
	const termsFile = join(directory, 'terms.json');
	await writeFile(termsFile, JSON.stringify({srcLang: 'en', units: terms.map(term => ({term}))}));
	mockList.mockResolvedValue({items: lokaliseKeys, hasNextPage: () => false});

	const configuration = {
		terms: [{terms: termsFile, type: 'json', tag: 'json'}],
		lokalise: {platforms: ['web'], obsoleteKeyTag: 'Obsolete'},
	} as unknown as Configuration;

	await new TagObsoleteKeysCommand(
		configuration,
		new TMSClient('api-key', 'project', configuration.lokalise),
	).run();
}

test('Restores an archived key that is in use again', async () => {
	await runCommand(['Preset'], [lokaliseKey(1, 'Preset', ['json', 'Obsolete'], true)]);

	expect(mockBulkUpdate.mock.calls).toEqual([
		[{keys: [{key_id: 1, is_archived: false, tags: ['json'], merge_tags: false}]}, {project_id: 'project'}],
	]);
});

test('Removes the obsolete tag from a key in use that is not archived', async () => {
	await runCommand(['Preset'], [lokaliseKey(1, 'Preset', ['json', 'Obsolete'], false)]);

	expect(mockBulkUpdate.mock.calls).toEqual([
		[{keys: [{key_id: 1, is_archived: false, tags: ['json'], merge_tags: false}]}, {project_id: 'project'}],
	]);
});

test('Restores an archived key in use that has no obsolete tag', async () => {
	await runCommand(['Preset'], [lokaliseKey(1, 'Preset', ['json'], true)]);

	expect(mockBulkUpdate.mock.calls).toEqual([
		[{keys: [{key_id: 1, is_archived: false, tags: ['json'], merge_tags: false}]}, {project_id: 'project'}],
	]);
});

test.each([
	['an empty array', []],
	['an empty object', {}],
	['nothing', undefined],
])('Tags obsolete keys after a restore when Lokalise returns %s as errors', async (_, errors) => {
	mockBulkUpdate.mockResolvedValue({items: [], errors});

	await runCommand(['Preset'], [
		lokaliseKey(1, 'Preset', ['json', 'Obsolete'], true),
		lokaliseKey(2, 'Gone', ['json'], false),
	]);

	expect(mockBulkUpdate.mock.calls.map(([{keys}]) => keys)).toEqual([
		[{key_id: 1, is_archived: false, tags: ['json'], merge_tags: false}],
		[{key_id: 2, tags: ['Obsolete'], merge_tags: true}],
	]);
});

test.each([
	['an array', [{message: 'Key is locked'}]],
	['an object', {1: {message: 'Key is locked'}}],
])('Reports restore errors that Lokalise returns as %s', async (_, errors) => {
	mockBulkUpdate.mockResolvedValue({items: [], errors});
	const client = new TMSClient('api-key', 'project', {platforms: ['web']} as unknown as Configuration['lokalise']);

	const result = await client.restoreKeys([{
		tmsId: 1,
		tmsKeyName: 'Preset',
		originalId: 'Preset',
		description: '',
		meaning: '',
		tags: ['json'],
		isArchived: true,
	}], 'Obsolete');

	expect(result.errors).toEqual([{message: 'Key is locked'}]);
});

test('Leaves an active key as it is and only tags an obsolete key', async () => {
	await runCommand(['Preset'], [
		lokaliseKey(1, 'Preset', ['json'], false),
		lokaliseKey(2, 'Gone', ['json', 'Obsolete'], true),
	]);

	expect(mockBulkUpdate.mock.calls).toEqual([
		[{keys: [{key_id: 2, tags: ['Obsolete'], merge_tags: true}]}, {project_id: 'project'}],
	]);
});

test('Asks Lokalise for archived keys too', async () => {
	await runCommand(['Preset'], []);

	expect(mockList).toHaveBeenCalledWith(expect.objectContaining({filter_archived: 'include'}));
});

test('Restores keys in batches', async () => {
	const terms = Array.from({length: 501}, (_, index) => `Term ${index}`);
	await runCommand(terms, terms.map((term, index) => lokaliseKey(index, term, ['json', 'Obsolete'], true)));

	expect(mockBulkUpdate.mock.calls.map(([{keys}]) => keys.length)).toEqual([500, 1]);
});
