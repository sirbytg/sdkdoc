/* 滚动淡入 */
(function(){
  var items = document.querySelectorAll(".fade");
  if(!("IntersectionObserver" in window)){
    items.forEach(function(el){ el.classList.add("in"); });
    return;
  }
  var io = new IntersectionObserver(function(entries){
    entries.forEach(function(e){
      if(e.isIntersecting){ e.target.classList.add("in"); io.unobserve(e.target); }
    });
  }, { threshold: 0.12 });
  items.forEach(function(el){ io.observe(el); });

  /* 导航高亮 */
  var links = Array.prototype.slice.call(document.querySelectorAll('.nav ul a'));
  window.addEventListener('scroll', function(){
    var y = window.scrollY + 90, cur = '#top';
    ['#top','#about','#contact'].forEach(function(id){
      var el = document.querySelector(id);
      if(el && el.offsetTop <= y) cur = id;
    });
    links.forEach(function(a){
      var on = a.getAttribute('href') === cur;
      a.style.color = on ? 'var(--blue)' : '';
      a.style.background = on ? 'var(--blue-soft)' : '';
    });
  }, { passive: true });
})();
//（注：内容由AI生成）
