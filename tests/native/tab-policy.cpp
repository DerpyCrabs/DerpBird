#include "DerpBirdTabPolicy.h"
#include <cassert>
#include <vector>

using Ladybird::TabPolicy::TabNode;
using Ladybird::TabPolicy::shortcut_target_index;
using Ladybird::TabPolicy::successor_index_for_close;

static int pick_id(std::vector<TabNode> const& tabs, int closing_index, std::vector<int> const& batch = {})
{
    int index = successor_index_for_close(tabs, closing_index, batch);
    return index >= 0 ? tabs[index].id : 0;
}

int main()
{
    // 1. Foreground child returns immediately to its opener even when opener has older children.
    {
        std::vector<TabNode> tabs {
            { .id = 1 },
            { .id = 4, .tree_parent = 1, .return_opener = 1, .activated_on_open = true },
            { .id = 2, .tree_parent = 1 },
            { .id = 3, .tree_parent = 1 },
            { .id = 5 },
        };
        assert(pick_id(tabs, 1) == 1);
    }

    // 2. Foreground chain P -> C -> G closes back G -> C -> P.
    {
        std::vector<TabNode> tabs {
            { .id = 1 },
            { .id = 2, .tree_parent = 1, .return_opener = 1, .activated_on_open = true },
            { .id = 3, .tree_parent = 1, .return_opener = 2, .activated_on_open = true },
            { .id = 4, .tree_parent = 1 },
        };
        assert(pick_id(tabs, 2) == 2);
        tabs.erase(tabs.begin() + 2);
        assert(pick_id(tabs, 1) == 1);
    }

    // 3. Foreground tab that opened background batch children advances into its first batch child.
    {
        std::vector<TabNode> tabs {
            { .id = 1 },
            { .id = 2, .tree_parent = 1, .return_opener = 1, .activated_on_open = true },
            { .id = 3, .tree_parent = 1, .return_opener = 2, .activated_on_open = false },
            { .id = 4, .tree_parent = 1, .return_opener = 2, .activated_on_open = false },
        };
        assert(pick_id(tabs, 1, { 3, 4 }) == 3);
    }

    // 4. Visual order governs reordered siblings once opener is forgotten (never creation ID).
    {
        // Reordered so id=4 is visually before id=2 and id=3.
        std::vector<TabNode> tabs {
            { .id = 1 },
            { .id = 4, .tree_parent = 1 },
            { .id = 2, .tree_parent = 1 },
            { .id = 3, .tree_parent = 1 },
            { .id = 5 },
        };
        assert(pick_id(tabs, 1) == 2); // next visual sibling
        assert(pick_id(tabs, 3) == 2); // last child in group -> previous visual sibling
        assert(pick_id(tabs, 0) == 4); // closing parent -> first visual child
    }

    // 5. Closing the only remaining child in a group returns to its parent (not jumping outside).
    {
        std::vector<TabNode> tabs {
            { .id = 1 },
            { .id = 2, .tree_parent = 1 },
            { .id = 3 },
        };
        assert(pick_id(tabs, 1) == 1);
    }

    // 6. Background reading queue: close C1 -> C2 -> C3 -> returns to parent P.
    {
        std::vector<TabNode> tabs {
            { .id = 1 },
            { .id = 2, .tree_parent = 1 },
            { .id = 3, .tree_parent = 1 },
            { .id = 4, .tree_parent = 1 },
            { .id = 5 },
        };
        assert(pick_id(tabs, 1) == 3);
        tabs.erase(tabs.begin() + 1);
        assert(pick_id(tabs, 1) == 4);
        tabs.erase(tabs.begin() + 1);
        assert(pick_id(tabs, 1) == 1);
    }

    // 7. Standard top-level tabs: right neighbor, then left neighbor.
    {
        std::vector<TabNode> tabs {
            { .id = 10 },
            { .id = 20 },
            { .id = 30 },
        };
        assert(pick_id(tabs, 1) == 30);
        assert(pick_id(tabs, 2) == 20);
        assert(pick_id(tabs, 0) == 20);
    }

    // 8. Pinned tab foreground child returns to pinned tab; once forgotten, uses visual neighbor.
    {
        std::vector<TabNode> tabs {
            { .id = 1, .pinned = true },
            { .id = 2, .pinned = true },
            { .id = 3, .return_opener = 1, .activated_on_open = true },
            { .id = 4 },
        };
        assert(pick_id(tabs, 2) == 1);
        tabs[2].return_opener = 0;
        tabs[2].activated_on_open = false;
        assert(pick_id(tabs, 2) == 4);
        // Closing pinned tab goes to adjacent pinned tab (never teleports to unpinned child).
        assert(pick_id(tabs, 0) == 2);
    }

    // 9. Split partner always wins when closing a split half.
    {
        std::vector<TabNode> tabs {
            { .id = 1, .split_partner = 2 },
            { .id = 2, .split_partner = 1 },
            { .id = 3, .tree_parent = 1 },
        };
        assert(pick_id(tabs, 0) == 2);
        assert(pick_id(tabs, 1) == 1);
    }

    // 10. Userscript explicit parent wins over general order.
    {
        std::vector<TabNode> tabs {
            { .id = 1 },
            { .id = 2 },
            { .id = 3, .script_parent = 1 },
            { .id = 4 },
        };
        assert(pick_id(tabs, 2) == 1);
    }

    // 11. Closing the only tab in a workspace returns -1.
    {
        std::vector<TabNode> tabs { { .id = 1 } };
        assert(successor_index_for_close(tabs, 0) == -1);
    }

    // 12. Ctrl+1..8 ignore out-of-range slots; Ctrl+9 (-1) selects last tab.
    assert(shortcut_target_index(0, 0) == -1);
    assert(shortcut_target_index(0, -1) == -1);
    assert(shortcut_target_index(3, 0) == 0);
    assert(shortcut_target_index(3, 2) == 2);
    assert(shortcut_target_index(3, 3) == -1);
    assert(shortcut_target_index(3, 7) == -1);
    assert(shortcut_target_index(3, -1) == 2);

    return 0;
}
