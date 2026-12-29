import { info, warning } from '@actions/core';
import { readFile } from 'fs/promises';
import { Command } from '../lib/command.js';
import { Configuration } from '../lib/configuration/configuration.js';
import { TMSClient } from '../lib/lokalise-api/tms-client.js';
import { ReaderFactory } from '../lib/translation-files/reader-factory.js';
import { ExtractedKey, TMSKey } from '../lib/translation-key.js';

export class TagObsoleteKeysCommand implements Command {
	private readonly obsoleteKeyTag: string;

	constructor(
		private readonly configuration: Configuration,
		private readonly tmsClient: TMSClient,
	) {
		if (!configuration.lokalise.obsoleteKeyTag) {
			throw new Error("No tag set to tag obsolete keys");
		}

		this.obsoleteKeyTag = configuration.lokalise.obsoleteKeyTag;
	}

	public async run(): Promise<void> {
		info(`Read keys from input files`);
		const inputKeys = await this.parseTermsFiles();

		info(`Fetch keys currently stored in the TMS`);
		const tmsKeys = await this.tmsClient.getKeys();
		info(`Keys fetched (${tmsKeys.length})`);

		const {keysInUse, obsoleteKeys} = this.tmsClient.diffExtractedKeysWithTMSKeys(inputKeys, tmsKeys);

		await this.restoreKeysInUse(keysInUse);
		await this.tagObsoleteKeys(obsoleteKeys);
	}

	private async restoreKeysInUse(keysInUse: TMSKey[]): Promise<void> {
		const keysToRestore = keysInUse.filter((key) => key.isArchived || key.tags.includes(this.obsoleteKeyTag));

		if (!keysToRestore.length) {
			info(`No keys to restore found`);
			return;
		}

		info(`Restore keys that are in use again: ${keysToRestore.map((key) => key.tmsKeyName).join(', ')}`);

		const result = await this.tmsClient.restoreKeys(keysToRestore, this.obsoleteKeyTag);

		if (result.errors.length) {
			warning(`Error while restoring keys: ${JSON.stringify(result.errors)}`);
		}

		info(`${result.items.length} of ${keysToRestore.length} keys restored`);
	}

	private async tagObsoleteKeys(obsoleteKeys: TMSKey[]): Promise<void> {
		if (!obsoleteKeys.length) {
			info(`No obsolete keys found`);
			return;
		}

		info(`${obsoleteKeys.length} Obsolete ${obsoleteKeys.length === 1 ? 'key' : 'keys'} found`);

		const result = await this.tmsClient.tagKeys(obsoleteKeys, this.obsoleteKeyTag);

		if (result.errors.length) {
			warning(`Error while tagging obsolete keys`);
		}

		info(`Obsolete keys tagged with ${this.obsoleteKeyTag}`);
	}

	private async parseTermsFiles(): Promise<ExtractedKey[]> {
		let keys: ExtractedKey[] = [];
		for (const source of this.configuration.terms) {
			const reader = await ReaderFactory.factory(source.type);
			const input = await readFile(source.terms, 'utf-8');

			keys = [...keys, ...reader.parse(input)];
		}

		return keys;
	}
}
