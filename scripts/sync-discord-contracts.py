#!/usr/bin/env python3
"""Refresh API batch schemas and optionally the sibling bot's reviewed contract/fixtures."""
import argparse,json,pathlib,yaml
parser=argparse.ArgumentParser()
parser.add_argument('--bot',type=pathlib.Path,help='Path to the Discord_Bot working tree')
args=parser.parse_args()
root=pathlib.Path(__file__).resolve().parents[1]
text=(root/'openapi.yaml').read_text();spec=yaml.safe_load(text)
for file in (root/'docs/api/batches').glob('*.openapi.json'):
    doc=json.loads(file.read_text());changed=False
    for path in list(doc.get('paths',{})):
        if path.startswith('/discord/') and path in spec['paths']:
            doc['paths'][path]=spec['paths'][path];changed=True
    if '/discord/cases' in doc.get('paths',{}):
        for path in ['/discord/cases/{id}/execution','/discord/cases/{id}/retry','/discord/evidence/{id}/attachments/{index}']:
            doc['paths'][path]=spec['paths'][path]
    for name in list(doc.get('components',{}).get('schemas',{})):
        if name.startswith('Discord') and name in spec['components']['schemas']:
            doc['components']['schemas'][name]=spec['components']['schemas'][name];changed=True
    if changed:file.write_text(json.dumps(doc,indent=2)+'\n')
if args.bot:
    bot=args.bot.resolve()
    if not (bot/'tools/generate_contracts.py').is_file():parser.error('Expected a Discord_Bot working tree')
    (bot/'contracts').mkdir(exist_ok=True)
    (bot/'contracts/openapi.yaml').write_text(text)
    (bot/'contracts/discord-settings-cases.json').write_bytes((root/'contracts/discord-settings-cases.json').read_bytes())
