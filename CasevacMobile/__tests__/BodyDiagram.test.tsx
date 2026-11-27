/**
 * Body chart gestures: touching shows the magnifier lens, lifting the
 * finger drops a mark, tapping a mark opens it with Remove / Done.
 */
import React from 'react';
import ReactTestRenderer, { act } from 'react-test-renderer';
import { Text } from 'react-native';
import { BodyDiagram } from '../src/components/BodyDiagram';

// Unmeasured, each figure is drawn 290 wide for its 500-unit frame.
const SCALE = 500 / 290;
const at = (x: number, y: number) => ({
  nativeEvent: { locationX: x / SCALE, locationY: y / SCALE },
});

function render(value: string[], onChange?: (v: string[]) => void) {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  act(() => {
    tree = ReactTestRenderer.create(
      <BodyDiagram value={value} onChange={onChange} />,
    );
  });
  return tree;
}
const texts = (tree: ReactTestRenderer.ReactTestRenderer) =>
  tree.root
    .findAllByType(Text)
    .map(t => [].concat(t.props.children).join(''))
    .join(' | ');
const chart = (tree: ReactTestRenderer.ReactTestRenderer, label: string) =>
  tree.root.find(
    n => n.props.accessibilityLabel === label && n.props.onResponderGrant,
  );

test('touch shows the magnifier, it follows the finger, lift drops the pin and hides it', () => {
  const onChange = jest.fn();
  const tree = render([], onChange);
  const front = chart(tree, 'Body chart, front');

  act(() => {
    front.props.onResponderGrant(at(250, 60));
  });
  expect(texts(tree)).toContain('Head (front)');
  act(() => {
    front.props.onResponderMove(at(195, 545));
  });
  expect(texts(tree)).toContain('Right thigh, upper third (front)');
  act(() => {
    front.props.onResponderRelease(at(195, 545));
  });
  expect(onChange).toHaveBeenCalledWith(['THR-F:390,556']);
  // The magnifier is gone once the finger lifts.
  expect(texts(tree)).not.toContain('Right thigh, upper third (front)');
});

test('the pin is saved relative to the figure, whatever size it is drawn at', () => {
  const onChange = jest.fn();
  const tree = render([], onChange);
  // A narrower chart: each figure is now drawn 244 wide instead of 290.
  const box = tree.root.find(
    n => typeof n.props.onLayout === 'function' && n.props.style,
  );
  act(() => box.props.onLayout({ nativeEvent: { layout: { width: 600 } } }));
  const small = 500 / 244;
  const front = chart(tree, 'Body chart, front');
  const spot = {
    nativeEvent: { locationX: 195 / small, locationY: 545 / small },
  };
  act(() => {
    front.props.onResponderGrant(spot);
    front.props.onResponderRelease(spot);
  });
  expect(onChange).toHaveBeenCalledWith(['THR-F:390,556']);
});

test('lifting outside the body drops nothing', () => {
  const onChange = jest.fn();
  const tree = render([], onChange);
  const back = chart(tree, 'Body chart, back');
  act(() => {
    back.props.onResponderGrant(at(20, 20));
  });
  expect(texts(tree)).toContain('Outside the body');
  act(() => {
    back.props.onResponderRelease(at(20, 20));
  });
  expect(onChange).not.toHaveBeenCalled();
});

test('tap a mark to open it, then remove it', () => {
  const onChange = jest.fn();
  const tree = render(['THR-F:390,556', 'HD-B'], onChange);
  const front = chart(tree, 'Body chart, front');
  act(() => {
    front.props.onResponderGrant(at(197, 547));
    front.props.onResponderRelease(at(197, 547));
  });
  expect(texts(tree)).toContain('1 · THR-F');
  const remove = tree.root.find(
    n => n.props.accessibilityLabel === 'Remove this mark' && n.props.onPress,
  );
  act(() => remove.props.onPress());
  expect(onChange).toHaveBeenCalledWith(['HD-B']);
});

test('slide an existing mark to move it', () => {
  const onChange = jest.fn();
  const tree = render(['THR-F:390,556'], onChange);
  const front = chart(tree, 'Body chart, front');
  act(() => {
    front.props.onResponderGrant(at(195, 545));
  });
  act(() => {
    front.props.onResponderMove(at(190, 690));
  });
  act(() => {
    front.props.onResponderRelease(at(190, 690));
  });
  expect(onChange).toHaveBeenCalledWith([expect.stringMatching(/^KNR-F:/)]);
});

test('read only: marks with their meaning, no gestures', () => {
  const tree = render(['THR-F:390,556', 'LLL-F']);
  expect(
    tree.root.findAll(n => typeof n.props.onResponderGrant === 'function'),
  ).toHaveLength(0);
  const t = texts(tree);
  expect(t).toContain('Right thigh, upper third (front)');
  expect(t).toContain('Left lower leg (front)');
});
