// Lets tests import the app's TypeScript modules exactly as they are written.
import {registerHooks} from 'node:module';
import {existsSync} from 'node:fs';
import {extname} from 'node:path';
import {fileURLToPath} from 'node:url';

registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith('.') && !extname(specifier) && context.parentURL?.startsWith('file:') && existsSync(fileURLToPath(new URL(specifier + '.ts', context.parentURL)))) specifier += '.ts';
    return next(specifier, context);
  },
  load: (url, context, next) => next(url, url.endsWith('.json') ? {...context, importAttributes: {type: 'json'}} : context),
});
