#pragma once
#include "model.hpp"
namespace ef {
struct Demand {
    int edge;
    bool pipe;
    int a, b;
};
struct ChannelCuts {
    int w, h;
    std::vector<unsigned char> blocked;
    std::vector<Demand> legs;
    explicit ChannelCuts(Box board) : w(board.w), h(board.h), blocked(board.area()) {}
    int index(Box b) const;
    void mask(Box b, bool beltFree, bool pipeFree);
    void connect(int edge, bool pipe, Box a, Box b);
    int evaluate(J *output = nullptr, const std::vector<std::string> *names = nullptr) const;
};
J widthCheck(const J &input);
} // namespace ef
