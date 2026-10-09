const { buildPreviewPages, loadForm, COUNTRY_NAME } = require('../../utils/italyForm');
const { findTemplate } = require('../../utils/visaData');
const { buildDefaultApplicationTitle, normalizeTitle } = require('../../utils/applicationTitle');
const { resolvePreviewImages } = require('../../utils/cloudAssets');
const { exportApplicationPdf, getPdfExportErrorMessage, getPdfExportErrorTitle } = require('../../utils/pdfExport');
const { hideExportProgress, showExportProgress } = require('../../utils/exportProgress');
const { getHomeShareMessage } = require('../../utils/share');

const APPLICATIONS_KEY = 'visa_applications';

Page({
  data: {
    application: null,
    pages: [],
    pageIndex: 0,
    currentPage: null,
    showLabels: false,
    pendingCount: 0,
    overflowCount: 0,
    overflowFields: [],
    isTemplatePreview: false,
    exportProgressVisible: false,
    exportProgressStage: 'generating',
    exportProgress: 8,
    exportProgressStyle: 'width: 8%;',
  },

  onLoad(options) {
    this._pageActive = true;
    wx.showLoading({ title: '预览加载中', mask: true });
    this.initializePreview(options)
      .catch((err) => {
        if (!this._pageActive) return;
        console.error('Load preview resources failed:', err);
        wx.showModal({
          title: '预览资源加载失败',
          content: err.message || String(err),
          showCancel: false,
        });
      })
      .then(
        () => wx.hideLoading(),
        () => wx.hideLoading(),
      );
  },

  onUnload() {
    this._pageActive = false;
    hideExportProgress(this);
  },

  onShareAppMessage() {
    return getHomeShareMessage();
  },

  initializePreview(options) {
    const { applicationId, templateId } = options;
    if (!applicationId && templateId) {
      return this.loadTemplatePreview(templateId);
    }

    const applications = wx.getStorageSync(APPLICATIONS_KEY) || [];
    const application = applications.find((item) => item.id === applicationId);
    if (!application) {
      wx.showToast({ title: '表格不存在', icon: 'none' });
      return Promise.resolve();
    }

    return loadForm(application.templateId, application.templateVersion).then((form) => {
      const values = application.values || {};
      const pages = buildPreviewPages(form, values);
      const pendingCount = pages.reduce(
        (n, page) => n + page.overlays.filter((o) => !o.filled && !o.manual).length,
        0,
      );
      const overflowCount = pages.reduce(
        (n, page) => n + page.overlays.filter((o) => o.overflow && !o.manual).length,
        0,
      );
      const overflowFields = pages.flatMap((page) => page.overlays
        .filter((overlay) => overlay.overflow && !overlay.manual)
        .map((overlay) => ({
          page: page.page,
          label: overlay.label || overlay.name || '未命名字段',
          name: overlay.name || '',
        })));
      return resolvePreviewImages(pages).then((resolvedPages) => {
        if (!this._pageActive) return;
        this.setData({
          application,
          pages: resolvedPages,
          pageIndex: 0,
          currentPage: resolvedPages[0] || null,
          pendingCount,
          overflowCount,
          overflowFields,
          isTemplatePreview: false,
        });
      });
    });
  },

  onPreviewImageError() {
    console.error('PDF preview image load failed:', this.data.currentPage && this.data.currentPage.previewImage);
    wx.showToast({ title: '预览图加载失败', icon: 'none' });
  },

  onPreviewImageLoad() {
    console.log('PDF preview image loaded:', this.data.currentPage && this.data.currentPage.previewImage);
  },

  loadTemplatePreview(templateId) {
    return loadForm(templateId).then((form) => {
      const template = findTemplate(templateId);
      const pages = form.pages.map((page) => ({
        page: page.page,
        previewImage: page.previewImage,
        overlays: [],
      }));
      const application = {
        title: template ? template.version.name : form.title,
        country: template ? template.country.name : form.country,
        visaType: template ? template.visaType.name : '原始表格',
      };

      return resolvePreviewImages(pages).then((resolvedPages) => {
        if (!this._pageActive) return;
        this.setData({
          application,
          pages: resolvedPages,
          pageIndex: 0,
          currentPage: resolvedPages[0] || null,
          pendingCount: 0,
          overflowCount: 0,
          isTemplatePreview: true,
        });
      });
    });
  },

  switchPage(e) {
    const pageIndex = Number(e.currentTarget.dataset.index);
    this.setData({ pageIndex, currentPage: this.data.pages[pageIndex] });
  },

  prevPage() {
    if (this.data.pageIndex <= 0) return;
    const pageIndex = this.data.pageIndex - 1;
    this.setData({ pageIndex, currentPage: this.data.pages[pageIndex] });
  },

  nextPage() {
    if (this.data.pageIndex >= this.data.pages.length - 1) return;
    const pageIndex = this.data.pageIndex + 1;
    this.setData({ pageIndex, currentPage: this.data.pages[pageIndex] });
  },

  toggleLabels() {
    this.setData({ showLabels: !this.data.showLabels });
  },

  preventTouchMove() {},

  previewImage() {
    const urls = this.data.pages.map((page) => page.previewImage);
    wx.previewImage({ current: urls[this.data.pageIndex], urls });
  },

  editForm() {
    if (this.data.isTemplatePreview) return;
    if (!this.data.application) return;
    wx.redirectTo({
      url: `/pages/visa-form/index?applicationId=${this.data.application.id}`,
    });
  },

  backToHome() {
    wx.switchTab({
      url: '/pages/home/index',
    });
  },

  exportPdf() {
    if (this.data.isTemplatePreview) return;
    if (this.data.exportProgressVisible) return;
    const { application } = this.data;
    if (!application) return;
    if (this.data.overflowCount > 0) {
      const details = (this.data.overflowFields || []).slice(0, 5).map((field) => (
        `第 ${field.page} 页：${field.label}${field.name ? `（${field.name}）` : ''}`
      ));
      wx.showModal({
        title: '内容超出填写框',
        content: [
          `有 ${this.data.overflowCount} 项内容即使缩小字号后仍无法完整放入 PDF 填写框：`,
          ...details,
          '请修改后再导出。',
        ].join('\n'),
        confirmText: '返回修改',
        showCancel: false,
        success: () => this.editForm(),
      });
      return;
    }
    const fallback = buildDefaultApplicationTitle(application.country || COUNTRY_NAME);
    // 标题在导出环节填写（预览时不再弹框）。
    wx.showModal({
      title: '导出 PDF',
      editable: true,
      placeholderText: '请输入表格标题',
      content: normalizeTitle(application.title) || fallback,
      success: (res) => {
        if (!res.confirm) return;
        const title = normalizeTitle(res.content);
        if (!title) {
          wx.showToast({ title: '标题不能为空', icon: 'none' });
          return;
        }
        this.saveTitle(title);
        exportApplicationPdf({ ...application, title }, title, {
          onStage: (stage) => showExportProgress(this, stage),
        })
          .then(() => hideExportProgress(this))
          .catch((err) => {
            hideExportProgress(this);
            console.error('Export PDF failed:', err);
            wx.showModal({
              title: getPdfExportErrorTitle(err),
              content: getPdfExportErrorMessage(err),
              showCancel: false,
            });
          });
      },
    });
  },

  saveTitle(title) {
    const application = { ...this.data.application, title };
    const applications = wx.getStorageSync(APPLICATIONS_KEY) || [];
    const index = applications.findIndex((item) => item.id === application.id);
    if (index >= 0) {
      applications[index] = { ...applications[index], title };
      wx.setStorageSync(APPLICATIONS_KEY, applications);
    }
    this.setData({ application });
  },
});
