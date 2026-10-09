const { shouldShowA3PrintNotice } = require('../config/a3PrintNotice');
const { getTemplateConfig, resolveTemplateId } = require('../config/countryConfig');
const { loadForm } = require('./italyForm');

function confirmA3PrintOrder() {
  return new Promise((resolve) => {
    wx.showModal({
      title: '是否需要 A3 打印？',
      content: '部分大使馆要求使用 A3 纸打印。选择 A3 打印后，系统会将 PDF 最后一页调整到第一页，便于双面打印后折叠成册。',
      confirmText: '需要',
      cancelText: '不需要',
      success: (res) => resolve(Boolean(res.confirm)),
      fail: () => resolve(false),
    });
  });
}

// 草稿中的 key 是前端隐藏唯一 ID；云函数使用 schema/PDF 共同的 canonical name。
// 新记录直接使用随草稿保存的映射，缺少映射的旧记录会在导出前从 schema 恢复。
function buildAcroformFieldMap(form) {
  const fieldMap = {};
  ((form && form.fields) || []).forEach((field) => {
    fieldMap[field.id || field.name] = field.name;
  });
  return fieldMap;
}

function buildAcroformValues(application, recoveredFieldMap) {
  const storedValues = (application && application.values) || {};
  const fieldMap = {
    ...(recoveredFieldMap || {}),
    ...((application && application.acroformFieldMap) || {}),
  };
  const values = {};
  Object.keys(storedValues).forEach((fieldId) => {
    values[fieldMap[fieldId] || fieldId] = storedValues[fieldId];
  });
  return values;
}

function needsAcroformFieldMapRecovery(application) {
  const storedValues = (application && application.values) || {};
  const fieldMap = (application && application.acroformFieldMap) || {};
  return Object.keys(storedValues).some((fieldId) => (
    fieldId.indexOf('acroform_') === 0 && !fieldMap[fieldId]
  ));
}

function resolveAcroformValues(application) {
  if (!needsAcroformFieldMapRecovery(application)) {
    return Promise.resolve(buildAcroformValues(application));
  }
  // 兼容没有保存 acroformFieldMap 的旧草稿/旧分享记录。隐藏 ID 的生成规则
  // 来自对应版本 schema，因此重新加载同版本表单即可可靠恢复 PDF 原始字段名。
  return loadForm(application.templateId, application.templateVersion)
    .then((form) => buildAcroformValues(application, buildAcroformFieldMap(form)));
}

function exportApplicationPdf(application, title, progressHooks) {
  if (!application) {
    return Promise.reject(new Error('Application is required'));
  }
  if (!wx.cloud) {
    return Promise.reject(new Error('Cloud is unavailable'));
  }

  const a3PrintOrderPromise = shouldShowA3PrintNotice(application.templateVersion)
    ? confirmA3PrintOrder()
    : Promise.resolve(false);
  const hasCustomProgress = progressHooks && typeof progressHooks.onStage === 'function';
  const updateProgress = (stage) => {
    if (hasCustomProgress) progressHooks.onStage(stage);
  };
  const templateId = resolveTemplateId(application.templateId || 'italy');
  const configured = getTemplateConfig(templateId);
  // 旧草稿可能只保存了 templateId，没有 templateVersion。导出时以当前受控
  // 配置补齐云端所需的路径参数，同时保留草稿自带版本以保证版本一致性。
  const templateVersion = application.templateVersion
    || (configured && configured.template)
    || null;

  return a3PrintOrderPromise.then((a3PrintOrder) => {
    if (hasCustomProgress) updateProgress('generating');
    else wx.showLoading({ title: '生成中', mask: true });

    return resolveAcroformValues(application).then((values) => (
      wx.cloud.callFunction({
        name: 'picture_acroforms_merge_function',
        data: {
          type: 'fillPdfAcroForm',
          templateId,
          templateAsset: templateVersion ? {
            country: templateVersion.country,
            versionDir: templateVersion.versionDir,
            pdfFilename: templateVersion.pdfFilename,
          } : null,
          title,
          values,
          options: {
            // 云端统一将文字渲染为矢量轮廓并扁平化，导出为最终打印稿，
            // 不含可交互表单，跨阅读器（含微信内置阅读器）显示一致。
            a3PrintOrder,
          },
        },
      })
    ));
  }).then((res) => {
    const result = res.result || {};
    if (!result.success || !result.fileID) {
      console.error('Generate PDF failed:', result);
      const err = new Error(result.errMsg || 'Generate PDF failed');
      err.stage = 'generate';
      err.result = result;
      throw err;
    }
    console.log('Generate PDF result:', {
      fileID: result.fileID,
      filledCount: (result.filledFields || []).length,
      checkedCount: (result.checkedFields || []).length,
      missingCount: (result.missingFields || []).length,
      failedCount: (result.failedFields || []).length,
      unsupportedCount: (result.unsupportedFields || []).length,
      overflowCount: (result.overflowFields || []).length,
      sampleMissingFields: (result.missingFields || []).slice(0, 20),
      sampleFailedFields: (result.failedFields || []).slice(0, 10),
      sampleUnsupportedFields: (result.unsupportedFields || []).slice(0, 20),
      sampleOverflowFields: (result.overflowFields || []).slice(0, 10),
    });
    if (hasCustomProgress) updateProgress('downloading');
    else wx.showLoading({ title: '下载中', mask: true });
    return wx.cloud.downloadFile({ fileID: result.fileID }).then((downloadRes) => (
      new Promise((resolve, reject) => {
        wx.openDocument({
          filePath: downloadRes.tempFilePath,
          fileType: 'pdf',
          showMenu: true,
          success: () => resolve(result),
          fail: (err) => {
            err.stage = 'openDocument';
            reject(err);
          },
        });
      })
    )).catch((err) => {
      if (!err.stage) err.stage = 'download';
      throw err;
    });
  }).then((result) => {
    if (!hasCustomProgress) wx.hideLoading();
    return result;
  }).catch((err) => {
    if (!hasCustomProgress) wx.hideLoading();
    throw err;
  });
}

function getPdfExportErrorTitle(err) {
  const message = String((err && (err.errMsg || err.message)) || err || '');
  if (message.indexOf('FUNCTION_NOT_FOUND') >= 0 || message.indexOf('-501000') >= 0) {
    return '请先部署云函数';
  }
  return '导出失败';
}

function getPdfExportErrorMessage(err) {
  const result = err && err.result;
  if (result) {
    const parts = [
      result.errMsg,
      `filled=${(result.filledFields || []).length}`,
      `missing=${(result.missingFields || []).length}`,
      `failed=${(result.failedFields || []).length}`,
    ].filter(Boolean);
    const overflowFields = result.overflowFields || [];
    if (overflowFields.length) {
      parts.push(...overflowFields.slice(0, 5).map((item) => (
        `${item.label || item.field}: ${item.reason || '内容过长'}`
      )));
    }
    const firstFailed = result.failedFields && result.failedFields[0];
    if (firstFailed) parts.push(`${firstFailed.field}: ${firstFailed.message}`);
    const missingFields = result.missingFields || [];
    if (missingFields.length) {
      parts.push(`未匹配字段：${missingFields.slice(0, 5).join('、')}`);
    }
    return parts.join('\n');
  }

  const message = String((err && (err.errMsg || err.message)) || err || '未知错误');
  if (message.indexOf('FUNCTION_NOT_FOUND') >= 0 || message.indexOf('-501000') >= 0) {
    return '云端没有找到 picture_acroforms_merge_function。请确认已上传部署云函数，并且手机预览使用的是同一个云环境。';
  }
  const stage = err && err.stage ? `阶段：${err.stage}\n` : '';
  return `${stage}${message}`;
}

module.exports = {
  buildAcroformFieldMap,
  buildAcroformValues,
  exportApplicationPdf,
  getPdfExportErrorMessage,
  getPdfExportErrorTitle,
  needsAcroformFieldMapRecovery,
  resolveAcroformValues,
};
