#!/usr/bin/env node
'use strict';
import FileSystem from 'node:fs';
import Path from 'node:path/posix';
import ReadLine from 'node:readline';
import getopts from 'getopts';

const ARIB_INFINITY = 35999990;
type State = {format: Record<string,string[]>} & Record<string,any>;

type IAssDialogueAttr = Record<string,string> & {
    Layer?: string,
    Start: number,
    End: number,
    Style?: string,
    Name?: string,
    MarginL?: string,
    MarginR?: string,
    MarginV?: string,
    Effect?: string,
    Text: string
};
class AssDialogue {
    static PATTERN_TEXT_OVERRIDE = "\\{\\\\.*?\\}";
    attribs: IAssDialogueAttr;
    state: State;

    constructor(str: string, state: State) {
        let idx = 0, pos = 'Dialogue:'.length;
        const attribs: Record<string,string> = {};
        while(1) {
            const prev = pos+1;
            if(idx == state.format.events.length-1) {
                pos = -1
            }
            else {
                pos = str.indexOf(',', prev);
            }
            const value = str.substring(prev, pos===-1?Infinity:pos);
            attribs[state.format.events[idx++]] = value;
            if(pos===-1) break;
        }
        this.attribs = {
            ...attribs,
            Start: AssDialogue.parseTSString(attribs.Start),
            End: AssDialogue.parseTSString(attribs.End),
        } as IAssDialogueAttr;
        this.state = state;
    }

    offset(ms: number) {
        return this.offsetStart(ms).offsetEnd(ms);
    }

    offsetStart(ms: number) {
        this.attribs.Start += ms;
        return this;
    }

    offsetEnd(ms: number) {
        this.attribs.End += ms;
        return this;
    }

    toString(format: string = 'ass') {
        const attr: IAssDialogueAttr = {...this.attribs};
        switch(format) {
            case 'ass':
                return `Dialogue: ${attr.Layer},${AssDialogue.toASSTSString(attr.Start)},${AssDialogue.toASSTSString(attr.End)},${attr.Style},${attr.Name},${attr.MarginL},${attr.MarginR},${attr.MarginV},${attr.Effect},${attr.Text.replace(/\{\\3a&Hff&\}/g,'')}`;
            case 'webvtt': {
                const cue_props: Record<string,string> = {};
                const overrides = ((new RegExp(`^(${AssDialogue.PATTERN_TEXT_OVERRIDE})+`, 'g')).exec(attr.Text)?.[0].match(new RegExp(AssDialogue.PATTERN_TEXT_OVERRIDE, 'g')) || []).map(x=>x.substring(2,x.length-1));
                const alignment = ((assalign)=>{
                    const align = (assalign||2)-1;
                    return {
                        vertical: ~~(align/3),
                        horizontal: align%3,
                    }
                })(Number(overrides.find(x=>x.startsWith('an'))?.substring(2)));
                const pos = (()=>{
                    const r = overrides.find(x=>x.startsWith('pos'))?.match(/^pos\s*\(\s*(?<x>\d+)\s*,\s*(?<y>\d+)\s*\)/) as RegExpMatchArray&{groups:{x:string,y:string}};
                    if(!r) return;
                    return {
                        x: Number(r.groups.x),
                        y: Number(r.groups.y),
                    };
                })();
                if(alignment) {
                    cue_props.align = ['start','center','end'][alignment.horizontal];
                    cue_props.line = ['100%','50%','0%'][alignment.vertical];
                }
                if(pos) {
                    const {PlayResX, PlayResY} = this.state.scriptInfo || {};
                    if(!PlayResX || !PlayResY) {
                        throw new TypeError('position declared but no player resolution provided');
                    }
                    cue_props.position = `${~~((pos.x/PlayResX)*100)}%`;
                    cue_props.line = `${~~((pos.y/PlayResY)*100)}%`;
                }
                return `${AssDialogue.toVTTTSString(attr.Start)} --> ${AssDialogue.toVTTTSString(attr.End)}${cue_props?` ${Object.entries(cue_props).map(x=>x.join(':')).join(' ')}`:''}\n${attr.Text.replace(/\{\\.*?\}/g,'')}\n`;
            } break;
            default:
                throw new TypeError(`Unknown format '${format}'`)
        }
    }

    static from(str: string, state: State) {
        return new this(str, state);
    }

    static parseTSString(str: string) {
        const [time, ms] = str.split('.',2);
        const [hours, minutes, seconds] = time.split(':', 3);
        return Number(hours)*60*60*1000 + Number(minutes)*60*1000 + Number(seconds)*1000 + Number(ms.substring(0, 3).padEnd(3,'0'));
    }

    static toTSString(time: number) {
        return this.toASSTSString(time);
    }

    static toASSTSString(time: number) {
        return `${(~~(time/(60*60*1000))).toString().padStart(1,'0')}:${(~~(time%(60*60*1000)/(60*1000))).toString().padStart(2,'0')}:${(~~(time%(60*1000)/1000)).toString().padStart(2,'0')}.${(~~(time%1000)).toString().substring(0,2).padEnd(2,'0')}`;
    }

    static toVTTTSString(time: number) {
        return `${(~~(time/(60*60*1000))).toString().padStart(2,'0')}:${(~~(time%(60*60*1000)/(60*1000))).toString().padStart(2,'0')}:${(~~(time%(60*1000)/1000)).toString().padStart(2,'0')}.${(~~(time%1000)).toString().substring(0,3).padEnd(3,'0')}`;
    }
}

class AssDialogueQueue {
    _queue: AssDialogue[] = [];

    push(new_item: AssDialogue) {
        const buf: AssDialogue[] = [];
        for(let item;item = this._queue.shift();) {
            if(item.attribs.Start == new_item.attribs.Start) {
                this._queue.unshift(item);
                break;
            }
            item.attribs.End = new_item.attribs.Start;
            buf.push(item);
        }
        if(new_item.attribs.End != ARIB_INFINITY) {
            if(new_item.attribs.Text) {
                buf.push(new_item);
            }
        }
        else {
            if(new_item.attribs.Text) {
                this._queue.push(new_item);
            }
        }
        return buf;
    }

    flush() {
        return this._queue;
    }
}

const help = () => {
    process.stderr.write(`Usage: ${process.argv0} [options...] path

Options:
\t-i\t\t\tInput file path. If set, assume path as output path.
\t--shift\t\t\tShift time offset.
\t\t[<from_ms>:[<to_ms>:]]<time_ms>
\t--teikyou\t\tFind gap and shift back time_ms. Trigger error when specified gap not found.
\t\t[<gap_duration>:]<time_ms>\t
\t--style <key>=<value>\tOverride 'Default' style.

`);
}

(async () => {
    const opts = getopts(process.argv.slice(2), {
        string: [
            'i',
            'f',
        ],
        default: {
            'f': 'ass',
            'shift': 0,
            'teikyou': [],
            'style': [],
        },
    });

    if(!opts.i) {
        if(opts._.length == 1) {
            opts.i = opts._.shift();
        }
        else return help();
    }
    const inFileName = opts.i as string;
    const format = opts.f as string;
    const extname = {
        'webvtt': 'vtt',
    }[format] || format;
    const shifts = ((opts.shift instanceof Array ? opts.shift : [opts.shift]) as number[]|string[]).map(x => {
        let from: number = 0, to: number = Infinity, offset: number = 0;
        const arr = x.toString().split(':');
        switch(arr.length) {
            case 1: {
                offset = Number(arr[0]);
            } break;
            case 2: {
                from = Number(arr[0]);
                offset = Number(arr[1]);
            } break;
            case 3: {
                from = Number(arr[0]);
                to = Number(arr[1]);
                offset = Number(arr[2]);
            } break;
            default: {
                throw new TypeError(`Invalid option '${x}' for 'shift'`);
            }
        }
        return {
            from, to, offset
        };
    }).sort((a,b)=>a.from-b.from);
    const teikyou_skips = (opts.teikyou instanceof Array ? opts.teikyou as number[]|string[] : [opts.teikyou]).map((x: number|string) => {
        let gap: number, offset: number;
        if(x.toString().indexOf(':')!==-1) {
            [gap, offset] = x.toString().split(':',2).map(x=>Number(x));
        }
        else {
            gap = offset = Number(x);
        }
        return {gap, offset};
    })
    const styles: string[] = opts.style instanceof Array ? opts.style : [opts.style];
    const outFileName = opts._.length == 1 ? opts._[0] as string : inFileName.substring(0, inFileName.length - Path.extname(inFileName).length) + '_sorted.' + extname;

    const readStream = FileSystem.createReadStream(inFileName);
    const writeStream = FileSystem.createWriteStream(outFileName);

    const rl = ReadLine.createInterface({
        input: readStream,
        crlfDelay: Infinity
    });

    const queue = new AssDialogueQueue;
    const state: State = {
        clause: null,
        format: {},
    };
    let last_end = 0;
    let teikyou_offset = 0;
    for await(const line of rl) {
        if(line.startsWith('[') && line.endsWith(']')) {
            state.clause = line.substring(1, line.length-1);
            switch(format) {
                case 'ass': {
                    writeStream.write(line);
                    writeStream.write("\n");
                } break;
                case 'webvtt': {
                    switch(state.clause) {
                        case 'Script Info':
                            writeStream.write("WEBVTT\n");
                            break;
                        case 'Events':
                            writeStream.write("\n");
                            break;
                    }
                }
            }
            continue;
        }
        switch(state.clause) {
            case 'Script Info': {
                if(!state.scriptInfo) state.scriptInfo = {};
                if(line.indexOf(':') !== -1) {
                    const key = line.substring(0, line.indexOf(':'));
                    const value = line.substring(line.indexOf(':')+1).trimStart();
                    state.scriptInfo[key] = value;
                }
                if(format == 'ass') {
                    writeStream.write(line);
                    writeStream.write("\n");
                }
            } break;
            case 'V4+ Styles': {
                if(line.startsWith('Format: ')) {
                    state.format.styles = line.substring(line.indexOf(': ')+2).split(',').map(x=>x.replace(/^\s+|\s+$/g,''));
                    if(format == 'ass') {
                        writeStream.write(line);
                        writeStream.write("\n");
                    }
                    continue;
                }
                if(line.startsWith('Style: ')) {
                    if(!state.format.styles.length) {
                        console.error('Failed to parse styles');
                        process.exit(-1);
                    }
                    const row = Object.fromEntries(line.substring(line.indexOf(': ')+2).split(',', state.format.styles.length).map((val, idx) => ([state.format.styles[idx], val])));
                    for(const r of styles) {
                        const k = r.substring(0,r.indexOf('='));
                        const key = (state.format.styles as string[]).find(x=>x.toLowerCase()==k.toLowerCase());
                        const value = r.substring(r.indexOf('=')+1);
                        if(!key) {
                            console.error(`No such style key '${k}'`);
                            continue;
                        }
                        row[key] = value;
                    }
                    if(format == 'ass') {
                        writeStream.write(`Style: ${state.format.styles.map(k=>row[k]).join(',')}`);
                        writeStream.write("\n");
                    }
                    continue;
                }

                if(format == 'ass'){
                    writeStream.write(line);
                    writeStream.write("\n");
                }
            } break;
            case 'Events': {
                if(line.startsWith('Format: ')) {
                    state.format.events = line.substring(line.indexOf(': ')+2).split(',').map(x=>x.replace(/^\s+|\s+$/g,''));
                    if(format == 'ass') {
                        writeStream.write(line);
                        writeStream.write("\n");
                    }
                    continue;
                }
                const buf = queue.push(AssDialogue.from(line, state))
                if(buf.length) {
                    if(teikyou_skips[0]) {
                        const diff = buf[0].attribs.Start - last_end;
                        if(diff > teikyou_skips[0].gap) {
                            console.log(`Teikyou at ${(new Date(last_end)).toISOString().replace(/^.*T|Z$/g,'')} for ${teikyou_skips[0].gap}, diff = ${diff}, offset = ${teikyou_offset-teikyou_skips[0].offset}`);
                            teikyou_offset -= (teikyou_skips[0]).offset;
                            teikyou_skips.shift();
                        }
                    }
                    last_end = buf[buf.length-1].attribs.End;
                    writeStream.write(buf.map(v=>{
                        state.vtt_que_id=state.vtt_que_id||1;
                        v.offset(teikyou_offset);
                        v.offsetStart(shifts.filter(x=>x.from <= v.attribs.Start && x.to >= v.attribs.Start).reduce((sum, x) => sum + x.offset, 0));
                        v.offsetEnd(shifts.filter(x=>x.from <= v.attribs.End && x.to >= v.attribs.End).reduce((sum, x) => sum + x.offset, 0));
                        return `${format=='webvtt'?`${state.vtt_que_id++}\n`:''}${v.toString(format)}`;
                    }).join("\n") + "\n");
                }
            } break;
            default: {
                if(format == 'ass') {
                    writeStream.write(line);
                    writeStream.write("\n");
                }
            }
        }
    }
    if(format == 'ass') {
        writeStream.write(queue.flush().join("\n"));
    }
    if(teikyou_skips.length) {
        console.error(`Unable to locate teikyou_skips ${teikyou_skips.map(x=>`${x.gap}:${x.offset}`).join(', ')}`);
        process.exit(-1);
    }
})();
