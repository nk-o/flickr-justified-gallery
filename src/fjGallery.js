import { debounce } from 'throttle-debounce';
import rafSchd from 'raf-schd';
import justifiedLayout from 'better-justified-layout';

import global from './utils/global';
import getImgDimensions from './utils/get-img-dimensions';

const SCROLLBAR_LOOP_MARGIN = 600;

let instanceID = 0;

// fjGallery class
class FJGallery {
  constructor(container, userOptions) {
    const self = this;

    self.instanceID = instanceID;
    instanceID += 1;

    self.$container = container;

    self.images = [];

    self.defaults = {
      itemSelector: '.fj-gallery-item',
      imageSelector: 'img',
      gutter: 10, // supports object like `{ horizontal: 10, vertical: 10 }`.
      rowHeight: 320,
      rowHeightTolerance: 0.25, // [0, 1]
      maxRowsCount: Number.POSITIVE_INFINITY,
      edgeCaseMinRowHeight: 0.5,
      edgeCaseMaxRowHeight: 2.5,
      lastRow: 'left', // left, center, right, hide
      transitionDuration: '0.3s',
      calculateItemsHeight: false,
      resizeDebounce: 100,
      isRtl: self.css(self.$container, 'direction') === 'rtl',

      // events
      onInit: null, // function() {}
      onDestroy: null, // function() {}
      onAppendImages: null, // function() {}
      onBeforeJustify: null, // function() {}
      onJustify: null, // function() {}
    };

    // prepare data-options
    const dataOptions = self.$container.dataset || {};
    const pureDataOptions = {};
    Object.keys(dataOptions).forEach((key) => {
      const loweCaseOption = key.substr(0, 1).toLowerCase() + key.substr(1);
      if (loweCaseOption && typeof self.defaults[loweCaseOption] !== 'undefined') {
        pureDataOptions[loweCaseOption] = dataOptions[key];
      }
    });

    self.options = {
      ...self.defaults,
      ...pureDataOptions,
      ...userOptions,
    };

    self.pureOptions = {
      ...self.options,
    };

    // debounce for resize
    self.resize = debounce(self.options.resizeDebounce, self.resize);
    self.justify = rafSchd(self.justify.bind(self));
    self.onTransitionEnd = self.onTransitionEnd.bind(self);

    self.init();
  }

  // add styles to element
  // eslint-disable-next-line class-methods-use-this
  css(el, styles) {
    if (typeof styles === 'string') {
      return global.getComputedStyle(el).getPropertyValue(styles);
    }

    Object.keys(styles).forEach((key) => {
      el.style[key] = styles[key];
    });
    return el;
  }

  // set temporary transition with event listener
  applyTransition($item, properties) {
    const self = this;

    self.css($item, {
      'transition-property': properties.join(', '),
      'transition-duration': self.options.transitionDuration,
    });

    $item.addEventListener('transitionend', self.onTransitionEnd);
  }

  onTransitionEnd({ currentTarget }) {
    this.css(currentTarget, {
      'transition-property': '',
      'transition-duration': '',
    });
    currentTarget.removeEventListener('transitionend', this.onTransitionEnd);
  }

  getView() {
    return this.$container.ownerDocument.defaultView || global;
  }

  // untransformed, so a popup that opens with a zoom does not read as a resize
  getWidth() {
    return this.$container.offsetWidth;
  }

  // the fractional box width keeps 2.2.0 output, unless a transform scales it
  getLayoutWidth() {
    const rectWidth = this.$container.getBoundingClientRect().width;
    const width = this.getWidth();

    return Math.abs(rectWidth - width) < 1 ? rectWidth : width;
  }

  // Width taken by the scrollbars of the page and of every scrolling parent.
  getScrollbarsWidth() {
    const view = this.getView();
    const root = view.document.documentElement;
    let total = view.innerWidth - root.clientWidth;
    const getParent = (el) => el.parentElement || (el.parentNode && el.parentNode.host) || null;
    let parent = getParent(this.$container);

    while (parent && parent !== root) {
      total += parent.offsetWidth - parent.clientWidth;
      parent = getParent(parent);
    }

    return total;
  }

  // Window to recognize the scrollbar loop in: one turn of it takes the
  // debounce and the height transition.
  getLoopTime() {
    const { resizeDebounce, transitionDuration } = this.options;
    const transition =
      typeof transitionDuration === 'string'
        ? parseFloat(transitionDuration) * (/ms$/.test(transitionDuration) ? 1 : 1000) || 0
        : 0;

    return (parseFloat(resizeDebounce) || 0) + transition + SCROLLBAR_LOOP_MARGIN;
  }

  // lay out again when the container width changes, not the window
  observe() {
    const self = this;
    const view = self.getView();

    // absent in jsdom
    if (view.ResizeObserver) {
      self.resizeObserver = new view.ResizeObserver(() => {
        const width = self.getWidth();

        if (width && (self.isPending || !self.lastLayout || width !== self.lastLayout.width)) {
          self.resize();
        }
      });
      self.resizeObserver.observe(self.$container);
    }

    // captions can change height at a breakpoint without changing the width
    self.onWindowResize = () => {
      if (self.options.calculateItemsHeight) {
        self.resize();
      }
    };
    view.addEventListener('resize', self.onWindowResize);

    // late fonts change caption heights without changing the width
    if (view.document.readyState !== 'complete') {
      self.onWindowLoad = () => {
        self.resize();
      };
      view.addEventListener('load', self.onWindowLoad, { once: true });
    }
  }

  unobserve() {
    const self = this;
    const view = self.getView();

    if (self.resizeObserver) {
      self.resizeObserver.disconnect();
      self.resizeObserver = null;
    }
    view.removeEventListener('resize', self.onWindowResize);
    if (self.onWindowLoad) {
      view.removeEventListener('load', self.onWindowLoad);
      self.onWindowLoad = null;
    }
  }

  rememberLayout(width, layoutWidth) {
    const self = this;
    const view = self.getView();

    if (!self.lastLayout || self.lastLayout.width !== width) {
      self.beforeLayout = self.lastLayout;
      self.lastLayout = {
        width,
        layoutWidth,
        viewport: view.innerWidth,
        scrollbars: self.getScrollbarsWidth(),
        time: view.performance.now(),
      };
    }
  }

  // The gallery height can sit between the two states of a scrollbar around
  // it: the wide layout brings the scrollbar, the narrow one it leaves loses
  // it, and back. Items are placed in px, so the loop stops at the narrow
  // layout, which fits, and keeps it until the width changes again.
  isScrollbarLoop(width) {
    const self = this;
    const before = self.beforeLayout;
    const last = self.lastLayout;

    if (!before || !last) {
      return false;
    }

    const view = self.getView();
    const viewport = view.innerWidth;

    return (
      Math.abs(width - before.width) <= 1 &&
      width > last.width &&
      viewport === before.viewport &&
      viewport === last.viewport &&
      self.getScrollbarsWidth() < last.scrollbars &&
      view.performance.now() - last.time < self.getLoopTime()
    );
  }

  init() {
    const self = this;

    self.appendImages(self.$container.querySelectorAll(self.options.itemSelector));

    self.observe();

    // call onInit event
    if (self.options.onInit) {
      self.options.onInit.call(self);
    }
  }

  // append images
  appendImages($images) {
    const self = this;

    // check if jQuery
    if (global.jQuery && $images instanceof global.jQuery) {
      $images = $images.get();
    }

    if (!$images || !$images.length) {
      return;
    }

    $images.forEach(($item) => {
      // if $images is jQuery, for some reason in this array there is undefined item, that not a DOM,
      // so we need to check for $item.querySelector.
      if ($item && !$item.fjGalleryImage && $item.querySelector) {
        const $image = $item.querySelector(self.options.imageSelector);

        if ($image) {
          $item.fjGalleryImage = self;
          const data = {
            $item,
            $image,
            width: parseFloat($image.getAttribute('width')) || false,
            height: parseFloat($image.getAttribute('height')) || false,
            loadSizes() {
              const itemData = this;
              itemData.stopLoadSizes = getImgDimensions($image, (dimensions) => {
                if (itemData.width !== dimensions.width || itemData.height !== dimensions.height) {
                  itemData.width = dimensions.width;
                  itemData.height = dimensions.height;
                  self.resize();
                }
              });
            },
          };
          data.loadSizes();

          self.images.push(data);
        }
      }
    });

    // call onAppendImages event
    if (self.options.onAppendImages) {
      self.options.onAppendImages.call(self, [$images]);
    }

    self.justify();
  }

  // justify images
  justify() {
    const self = this;
    const justifyArray = [];
    const width = self.getWidth();
    const view = self.getView();

    // a hidden container keeps its layout until it gets a width again
    if (!width) {
      self.isPending = true;
      return;
    }

    self.isPending = false;

    const layoutWidth = self.getLayoutWidth();
    let containerWidth = layoutWidth;

    if (self.pin && self.pin.width === width && self.pin.viewport === view.innerWidth) {
      containerWidth = self.pin.layoutWidth;
    } else {
      self.pin = null;
      self.rememberLayout(width, containerWidth);
    }

    self.justifyCount = (self.justifyCount || 0) + 1;

    // call onBeforeJustify event
    if (self.options.onBeforeJustify) {
      self.options.onBeforeJustify.call(self);
    }

    self.images.forEach((data) => {
      if (data.width && data.height) {
        justifyArray.push(data.width / data.height);
      }
    });

    const justifiedOptions = {
      containerWidth,
      containerPadding: {
        top: parseFloat(self.css(self.$container, 'padding-top')) || 0,
        right: parseFloat(self.css(self.$container, 'padding-right')) || 0,
        bottom: parseFloat(self.css(self.$container, 'padding-bottom')) || 0,
        left: parseFloat(self.css(self.$container, 'padding-left')) || 0,
      },
      boxSpacing: self.options.gutter,
      targetRowHeight: self.options.rowHeight,
      targetRowHeightTolerance: self.options.rowHeightTolerance,
      maxNumRows: self.options.maxRowsCount,
      edgeCaseMinRowHeight: self.options.edgeCaseMinRowHeight,
      edgeCaseMaxRowHeight: self.options.edgeCaseMaxRowHeight,
      showWidows: self.options.lastRow !== 'hide',
    };
    const justifiedData = justifiedLayout(justifyArray, justifiedOptions);

    // Align last row
    if (
      justifiedData.widowCount &&
      (self.options.lastRow === 'center' || self.options.lastRow === 'right')
    ) {
      const lastItemData = justifiedData.boxes[justifiedData.boxes.length - 1];
      let gapSize = justifiedOptions.containerWidth - lastItemData.width - lastItemData.left;

      if (self.options.lastRow === 'center') {
        gapSize /= 2;
      }
      if (self.options.lastRow === 'right') {
        gapSize -= justifiedOptions.containerPadding.right;
      }

      for (let i = 1; i <= justifiedData.widowCount; i += 1) {
        justifiedData.boxes[justifiedData.boxes.length - i].left =
          justifiedData.boxes[justifiedData.boxes.length - i].left + gapSize;
      }
    }

    // RTL compatibility
    if (self.options.isRtl) {
      justifiedData.boxes.forEach((boxData, i) => {
        justifiedData.boxes[i].left =
          layoutWidth -
          justifiedData.boxes[i].left -
          justifiedData.boxes[i].width -
          justifiedOptions.containerPadding.right +
          justifiedOptions.containerPadding.left;
      });
    }

    const place = ($item, box, offset = 0) => {
      self.css($item, {
        transform: `translateX(${box.left}px) translateY(${box.top + offset}px) translateZ(0)`,
      });
    };
    const visible = [];
    const newlyVisible = [];

    self.images.forEach((data) => {
      const box = justifiedData.boxes[visible.length];

      if (box && data.width && data.height) {
        // An item that was not placed yet can have a transform in CSS, such as
        // a scale, which would change its height below. The first item is
        // already at its final place here.
        const isPlaced = visible.length && data.$item.style.transform;

        visible.push(data);

        if (data.$item.style.display === 'none') {
          newlyVisible.push(data);
        }

        if (self.options.transitionDuration && self.justifyCount > 1) {
          self.applyTransition(data.$item, ['transform']);
        }

        self.css(data.$item, {
          display: '',
          position: 'absolute',
          width: `${box.width}px`,
        });

        if (!self.options.calculateItemsHeight || !isPlaced) {
          place(data.$item, box);
        }
      } else {
        self.css(data.$item, {
          display: 'none',
        });
      }
    });

    // calculate actual items height, for all items at once: a read after each
    // write would make the browser lay out the page for every item.
    const rowsMaxHeight = {};

    if (self.options.calculateItemsHeight) {
      visible.forEach((data, i) => {
        const { row } = justifiedData.boxes[i];
        const { height } = data.$item.getBoundingClientRect();

        if (typeof rowsMaxHeight[row] === 'undefined' || rowsMaxHeight[row] < height) {
          rowsMaxHeight[row] = height;
        }
      });

      // The read rendered these items at another place, so they would slide
      // from there. Items that come back from `display: none` do not animate.
      if (newlyVisible.length) {
        newlyVisible.forEach(({ $item }) => self.css($item, { display: 'none' }));
        self.getWidth();
        newlyVisible.forEach(({ $item }) => self.css($item, { display: '' }));
      }
    }

    let additionalTopOffset = 0;

    if (self.options.calculateItemsHeight) {
      visible.forEach((data, i) => {
        const box = justifiedData.boxes[i];
        const prevBox = justifiedData.boxes[i - 1];

        // calculate additional offset based on actual items height.
        if (prevBox && prevBox.row !== box.row) {
          additionalTopOffset += rowsMaxHeight[prevBox.row] - prevBox.height;
        }

        place(data.$item, box, additionalTopOffset);
      });
    }

    // increase additional offset based on the latest row items height.
    if (self.options.calculateItemsHeight && Object.keys(rowsMaxHeight).length) {
      additionalTopOffset +=
        rowsMaxHeight[Object.keys(rowsMaxHeight).pop()] -
        justifiedData.boxes[justifiedData.boxes.length - 1].height;
    }

    if (self.options.transitionDuration) {
      self.applyTransition(self.$container, ['height']);
    }

    // Set container height.
    self.css(self.$container, {
      height: `${justifiedData.containerHeight + additionalTopOffset}px`,
    });

    // call onJustify event
    if (self.options.onJustify) {
      self.options.onJustify.call(self);
    }
  }

  // update options and resize gallery items
  updateOptions(options) {
    const self = this;
    self.options = {
      ...self.options,
      ...options,
    };
    self.justify();
  }

  destroy() {
    const self = this;

    self.unobserve();
    self.resize.cancel();
    self.justify.cancel();

    self.justifyCount = 0;

    // call onDestroy event
    if (self.options.onDestroy) {
      self.options.onDestroy.call(self);
    }

    // remove styles.
    self.css(self.$container, {
      height: '',
      transition: '',
    });
    self.$container.removeEventListener('transitionend', self.onTransitionEnd);
    self.images.forEach((data) => {
      data.stopLoadSizes();
      data.$item.removeEventListener('transitionend', self.onTransitionEnd);
      self.css(data.$item, {
        position: '',
        transform: '',
        transition: '',
        width: '',
        height: '',
      });
    });

    // delete fjGalleryImage instance from images
    self.images.forEach((val) => {
      delete val.$item.fjGalleryImage;
    });

    // delete fjGallery instance from container
    delete self.$container.fjGallery;
  }

  resize() {
    const self = this;
    const width = self.getWidth();

    if (!width) {
      self.isPending = true;
      return;
    }

    if (self.isScrollbarLoop(width)) {
      self.pin = {
        width,
        viewport: self.getView().innerWidth,
        layoutWidth: self.lastLayout.layoutWidth,
      };
    }

    self.justify();
  }
}

// global definition
const fjGallery = function (items, options, ...args) {
  // check for dom element
  // thanks: http://stackoverflow.com/questions/384286/javascript-isdom-how-do-you-check-if-a-javascript-object-is-a-dom-object
  if (
    typeof HTMLElement === 'object'
      ? items instanceof HTMLElement
      : items &&
        typeof items === 'object' &&
        items !== null &&
        items.nodeType === 1 &&
        typeof items.nodeName === 'string'
  ) {
    items = [items];
  }

  const len = items.length;
  let k = 0;
  let ret;

  for (k; k < len; k += 1) {
    if (typeof options === 'object' || typeof options === 'undefined') {
      if (!items[k].fjGallery) {
        // eslint-disable-next-line new-cap
        items[k].fjGallery = new FJGallery(items[k], options);
      }
    } else if (items[k].fjGallery) {
      // eslint-disable-next-line prefer-spread
      ret = items[k].fjGallery[options].apply(items[k].fjGallery, args);
    }
    if (typeof ret !== 'undefined') {
      return ret;
    }
  }

  return items;
};
fjGallery.constructor = FJGallery;

export default fjGallery;
