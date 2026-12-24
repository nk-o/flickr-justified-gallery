// get image dimensions
// thanks https://gist.github.com/dimsemenov/5382856

// One timer checks every image that has no size yet. An image that is not
// requested, such as a lazy one far down the page, waits here until it loads.
const pending = new Set();
let interval;

function getImgDimensions(img, cb) {
  const stop = () => {
    pending.delete(checkSize); // eslint-disable-line no-use-before-define
    if (!pending.size) {
      clearInterval(interval);
      interval = undefined;
    }
    img.removeEventListener('load', checkSize); // eslint-disable-line no-use-before-define
    img.removeEventListener('error', checkSize); // eslint-disable-line no-use-before-define
  };

  const checkSize = () => {
    // check for non-zero, non-undefined naturalWidth
    if (!img.naturalWidth) {
      return;
    }

    stop();
    cb({
      width: img.naturalWidth,
      height: img.naturalHeight,
    });
  };

  if (img.naturalWidth) {
    checkSize();
    return stop;
  }

  pending.add(checkSize);
  if (!interval) {
    interval = setInterval(() => pending.forEach((check) => check()), 100);
  }
  img.addEventListener('load', checkSize);
  img.addEventListener('error', checkSize);

  return stop;
}

export default getImgDimensions;
