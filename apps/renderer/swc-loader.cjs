const path = require('node:path');
const swc = require(path.resolve(__dirname, '../../apps/frontend/node_modules/next/dist/build/swc/index.js'));
module.exports = function (source) {
  const done = this.async();
  swc.loadBindings().then(()=>swc.transform(source, {
    filename:this.resourcePath, sourceMaps:false,
    jsc:{parser:{syntax:'typescript',tsx:this.resourcePath.endsWith('tsx'),dynamicImport:true},transform:{react:{runtime:'automatic',development:false}},target:'es2022'},
    module:{type:'es6'},
  })).then(r=>done(null,r.code),done);
};
