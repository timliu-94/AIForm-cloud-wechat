const assert = require('assert');
const {
  CONFIGURED_COUNTRIES,
  getDynamicPdfTemplate,
} = require('../pdf/templateAssets');
const {
  countries,
  isEnabled,
} = require('../../../miniprogram/config/countryConfig');

const configuredDirectories = countries.filter(isEnabled).map((country) => country.cloudDirectory);
assert.deepStrictEqual(Array.from(CONFIGURED_COUNTRIES).sort(), configuredDirectories.sort());

configuredDirectories.forEach((country) => {
  const template = getDynamicPdfTemplate({
    country,
    versionDir: 'version',
    pdfFilename: 'form.pdf',
  });
  assert.ok(template, `${country} should be allowed`);
  assert.ok(template.fileID.includes(`/country_forms/${country}/version/commonforms/form.pdf`));
});

// 每个前端已启用模板都必须能被云函数解析。这里使用真实的版本目录和文件名，
// 防止新增国家时漏加白名单、目录拼错，最终只在 PDF 导出时才暴露问题。
countries.filter(isEnabled).forEach((country) => {
  country.templates.filter(isEnabled).forEach((configured) => {
    const template = getDynamicPdfTemplate({
      country: configured.country,
      versionDir: configured.versionDir,
      pdfFilename: configured.pdfFilename,
    });
    assert.ok(template, `${configured.id} should be exportable`);
    assert.strictEqual(template.filename, configured.pdfFilename);
    assert.strictEqual(template.fileID, configured.assets.sourcePdf);
    assert.strictEqual(template.schemaFileID, configured.assets.acroformSchema);
  });
});

assert.strictEqual(getDynamicPdfTemplate({
  country: 'France',
  versionDir: 'version',
  pdfFilename: 'form.pdf',
}), null);
assert.strictEqual(getDynamicPdfTemplate({
  country: 'Italy',
  versionDir: '../private',
  pdfFilename: 'form.pdf',
}), null);

console.log('template asset allowlist tests passed');
