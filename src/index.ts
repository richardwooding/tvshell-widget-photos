import { defineWidget } from "@richardwooding/tvshell-widget-sdk";
import { mountFrame } from "./frame";

export default defineWidget({
  mount(root, ctx) {
    return mountFrame(root, ctx);
  },
});
