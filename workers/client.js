import { componentPack } from "demo-landing/components";
import { mount } from "@takazudo/zfb/zudo-react/client";
import { h } from "@takazudo/zfb/zudo-react";
const { document: page, linkedSource: frame } = JSON.parse(
  document.querySelector("#page").textContent,
);
const outlet = frame?.outlet.target;
function draw(nodes) {
  return nodes.map((node) => {
    const spec = componentPack.manifest.components.find(
      (c) => c.id === node.componentId,
    );
    const props = { ...node.props };
    for (const slot of spec.slots ?? []) {
      const children = draw(
        outlet?.parentId === node.id && outlet.slotId === slot.id
          ? page.root
          : (node.slots[slot.id] ?? []),
      );
      props[slot.prop] = slot.cardinality === "single" ? children[0] : children;
    }
    return h(
      componentPack.runtime.components[node.componentId].component,
      props,
    );
  });
}
const root = document.getElementById("app");
const content = draw(frame?.document.root ?? page.root);
root.setAttribute("data-zfb-island-skip-ssr", "Orrery");
root.setAttribute("data-zfb-transport", "json/1");
root.setAttribute("data-zfb-protocol", "zudo-react/1");
root.setAttribute("data-zfb-build", "landing");
root.replaceChildren();
const Root = Object.assign(() => content, { displayName: "Orrery" });
if (
  !mount(h(Root, null), root, {
    identity: { component: "Orrery", build: "landing" },
  })
)
  throw Error("Could not mount Orrery");
