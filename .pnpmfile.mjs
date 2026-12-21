import targets from "./src/scan/targets.json" with { type: "json" };

// A checkout builds its own binding. Only consumers of the packed CLI
// should resolve optional packages for the version being released.
export const hooks = {
    beforePacking(pkg) {
        if (pkg.name !== "@nuot/cli") return pkg;
        pkg.optionalDependencies = Object.fromEntries(
            Object.keys(targets).map((key) => [`@nuot/binding-${key}`, pkg.version]),
        );
        return pkg;
    },
};
