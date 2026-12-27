import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import * as browser from 'browser-helpers/browser-control';
import * as annotations from 'browser-helpers/browser-annotation-payload';
import * as native from '../src/shared-helpers';
import { renderConfigSpec, renderConfigTypes, renderHelperTypes } from '../scripts/shared-helper-types.mjs';

const NOW = Date.parse('2026-12-11T12:00:00Z');
const pool = (remainingPercentage: number, type = 'weekly', unlimited = false): native.ProviderQuotaType => ({
    type, remainingPercentage, isUnlimitedEntitlement: unlimited, usedRequests: 0, entitlementRequests: 100,
    usageAllowedWithExhaustedQuota: false, overage: 0,
});

describe('Rust shared helper boundary', () => {
    it('matches browser action validation and its error order', () => {
        const inputs: unknown[] = [
            undefined, null, [], '', {}, { action:'tabs' }, { action:'invalid' },
            { action:'click',ref:'e1' }, { action:'click',text:'x' }, { action:'wait',ms:60000 },
            { action:'wait',ms:60001 }, { action:'wait',ms:NaN }, { action:'wait',ms:Infinity },
            { action:'wait',text:'x',frame:'f1' }, { action:'wait',text:'x',ms:1 },
            { action:'wait',ms:1,frame:'f1' }, { action:'read',frame:'a b' },
            { action:'read',ref:'e1',frame:'f1' }, { action:'scroll' },
            { action:'scroll',direction:'up' }, { action:'navigate',direction:'reload' },
            { action:'request_human',text:' ' }, { action:'request_human',text:'😀'.repeat(1001) },
            { action:'paste_html',ref:'e1',html:'x'.repeat(128000),text:'x' },
            { action:'type',ref:'e1',text:'\ud800',submit:true },
            { action:'read',offset:9007199254740992 }, { action:'read',offset:undefined },
        ];
        const outcome = (validate: (value: unknown) => void, value: unknown) => {
            try { validate(value); return null; } catch (error) { return (error as Error).message; }
        };
        for (const value of inputs) expect(outcome(native.assertBrowserCommand,value),JSON.stringify(value)).toBe(outcome(browser.assertBrowserCommand,value));
        const command = { action: 'tabs' };
        expect(native.parseBrowserCommand(command)).toBe(command);
    });

    it('keeps annotation JSON byte-identical with UTF-16 and UTF-8 bounds', () => {
        const selection: native.BrowserAnnotationPayloadSelection = {
            type:'selection',kind:'element',immediate:false,
            rect:{x:1,y:2,width:3,height:4},
            page:{url:'https://example.com',title:'😀'.repeat(251),viewport:{width:100,height:100,devicePixelRatio:2}},
            element:{selector:'x'.repeat(2049),shadowHosts:[null,'host'],tag:'div',id:'x'.repeat(499)+'😀',
                classes:['a','😀'.repeat(65)],text:' \ud800\ntext ',outerHTML:'  '+'😀'.repeat(600)+' '},
        };
        const comments = [{ number:1,comment:'User\n"\ud800',selection }];
        expect(native.serializeBrowserAnnotations(comments)).toBe(annotations.serializeBrowserAnnotations(comments));
        expect(native.serializeBrowserAnnotations([])).toBe('');
        expect(() => native.serializeBrowserAnnotations([...comments,...comments])).toThrow('Annotation pin numbers must be unique positive integers.');
    });

    it('regenerates all browser and native contracts from Rust', () => {
        const data = JSON.parse(native.loadNativeSharedHelpers().sharedHelperData());
        const bindings = fs.readFileSync(path.join(__dirname,'../src/native-bindings.ts'),'utf8');
        expect(fs.readFileSync(path.join(__dirname,'../src/generated-helper-types.ts'),'utf8')).toBe(renderHelperTypes(data,bindings));
        expect(fs.readFileSync(path.join(__dirname,'../../coc-shared/src/coc/generated-helper-types.ts'),'utf8')).toBe(renderHelperTypes(data,bindings));
        expect(fs.readFileSync(path.join(__dirname,'../src/generated-config-spec.ts'),'utf8')).toBe(renderConfigSpec(data,true));
        expect(fs.readFileSync(path.join(__dirname,'../../coc-shared/src/coc/config/config-types.ts'),'utf8')).toBe(renderConfigTypes(data));
    });
});
