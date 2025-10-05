import React, { useRef, useEffect } from 'react';
import * as d3 from 'd3';

export default function WeatherChart({ hourly, units, width = 820, height = 320 }) {
  const containerRef = useRef(null);
  const tipRef = useRef(null);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    // prepare svg once
    let svg = d3.select(container).select('svg');
  const margin = { top: 12, right: 80, bottom: 36, left: 44 };
    const w = width - margin.left - margin.right;
    const h = height - margin.top - margin.bottom;

    if (svg.empty()) {
      svg = d3
        .select(container)
        .append('svg')
        .attr('viewBox', `0 0 ${width} ${height}`)
        .attr('width', '100%')
        .attr('height', height)
        .style('font-family', 'sans-serif');

      svg.append('g').attr('class', 'plot').attr('transform', `translate(${margin.left},${margin.top})`);
      svg.append('g').attr('class', 'legend').attr('transform', `translate(${margin.left + 6},6)`);
      svg.append('g').attr('class', 'x axis').attr('transform', `translate(${margin.left},${margin.top + h})`);
      svg.append('g').attr('class', 'y axis left').attr('transform', `translate(${margin.left},${margin.top})`);
      svg.append('g').attr('class', 'y axis right').attr('transform', `translate(${margin.left + w},${margin.top})`);

      // tooltip container
      const tip = d3.select(container).append('div').attr('class', 'd3-tip').style('position','absolute').style('visibility','hidden').style('background','#fff').style('border','1px solid #ccc').style('padding','6px').style('font-size','12px').style('border-radius','4px');
      tipRef.current = tip.node();
    }

    // if no data, clear plot
    if (!hourly || !hourly.time || !hourly.time.length) {
      d3.select(container).select('.plot').selectAll('*').remove();
      return;
    }

    // Build data array
  const times = hourly.time.map((t) => new Date(t));
    const temps = hourly.temperature_2m || [];
    const hums = hourly.relativehumidity_2m || [];
    const data = times.map((t, i) => ({ time: t, temp: temps[i], hum: hums[i] }));

    // scales
  // guard against constant or undefined temp values
  const tempVals = data.map(d => d.temp).filter(v => v !== undefined && v !== null);
  const yMin = tempVals.length ? d3.min(tempVals) - 1 : 0;
  const yMax = tempVals.length ? d3.max(tempVals) + 1 : 40;
  const x = d3.scaleTime().domain(d3.extent(data, (d) => d.time)).range([0, w]);
  const yTemp = d3.scaleLinear().domain([yMin, yMax]).nice().range([h, 0]);
    const yHum = d3.scaleLinear().domain([0, 100]).range([h, 0]);

    // axes
  const spanMs = d3.max(data, d => d.time) - d3.min(data, d => d.time);
    const tickCount = Math.min(12, data.length);
    let fmt = d3.timeFormat('%m-%d %H:%M');
    if (spanMs <= 24 * 3600 * 1000) fmt = d3.timeFormat('%H:%M');
    else if (spanMs > 7 * 24 * 3600 * 1000) fmt = d3.timeFormat('%Y-%m-%d');

    const xAxis = d3.axisBottom(x).ticks(tickCount).tickFormat(fmt);
    const yAxisLeft = d3.axisLeft(yTemp).ticks(6);
    const yAxisRight = d3.axisRight(yHum).ticks(6);

  // update axes
  svg.select('.x.axis').attr('transform', `translate(${margin.left},${margin.top + h})`).transition().duration(300).call(xAxis).selectAll('text').style('font-size', 10).attr('transform','rotate(-35)').attr('text-anchor','end');
  svg.select('.y.axis.left').attr('transform', `translate(${margin.left},${margin.top})`).transition().duration(300).call(yAxisLeft);
  svg.select('.y.axis.right').attr('transform', `translate(${margin.left + w},${margin.top})`).transition().duration(300).call(yAxisRight);

    const plot = svg.select('.plot');

    // line generators
    const lineTemp = d3.line().x((d) => x(d.time)).y((d) => yTemp(d.temp)).defined((d) => d.temp !== undefined && d.temp !== null);
    const lineHum = d3.line().x((d) => x(d.time)).y((d) => yHum(d.hum)).defined((d) => d.hum !== undefined && d.hum !== null);

  // temperature path
  let tempPath = plot.selectAll('.line-temp').data([data]);
  tempPath.enter().append('path').attr('class', 'line-temp').attr('fill', 'none').attr('stroke', '#ff7f0e').attr('stroke-width', 2).merge(tempPath).transition().duration(300).attr('d', lineTemp);
  tempPath.exit().remove();

    // humidity path
    let humPath = plot.selectAll('.line-hum').data([data]);
    humPath.enter().append('path').attr('class', 'line-hum').attr('fill', 'none').attr('stroke', '#1f77b4').attr('stroke-width', 1.5).attr('stroke-dasharray', '4 3').merge(humPath).transition().duration(300).attr('d', lineHum);
    humPath.exit().remove();

  // points for temp
  const dots = plot.selectAll('.dot').data(data.filter(lineTemp.defined()));
    dots.exit().transition().duration(150).attr('r',0).remove();
    dots.enter().append('circle').attr('class','dot').attr('r',0).attr('fill','#ff7f0e').merge(dots).transition().duration(200).attr('cx', d => x(d.time)).attr('cy', d => yTemp(d.temp)).attr('r', 3);

    // tooltip handlers
    const tip = d3.select(container).select('.d3-tip');
    plot.selectAll('.dot')
      .on('mouseover', (event, d) => {
        tip.style('visibility', 'visible').html(`\n          <strong>${d3.timeFormat('%Y-%m-%d %H:%M')(d.time)}</strong><br/>\n          Temp: ${d.temp} ${units?.temperature_2m || '°C'}<br/>\n          RH: ${d.hum} ${units?.relativehumidity_2m || '%'}\n        `);
      })
      .on('mousemove', (event) => {
        const rect = container.getBoundingClientRect();
        const xPos = event.clientX - rect.left + 10;
        const yPos = event.clientY - rect.top - 10;
        tip.style('top', `${yPos}px`).style('left', `${xPos}px`);
      })
      .on('mouseout', () => tip.style('visibility', 'hidden'));

    // legend
    const legend = svg.select('.legend');
    legend.selectAll('*').remove();
    legend.append('rect').attr('width', 240).attr('height', 36).attr('fill','rgba(255,255,255,0.9)').attr('stroke','#eee').attr('rx',6);
    legend.append('circle').attr('cx', 10).attr('cy',22).attr('r',5).attr('fill','#ff7f0e');
    legend.append('text').attr('x', 20).attr('y', 26).text(`Temperature (${units?.temperature_2m || '°C'})`).style('font-size',12);
    legend.append('circle').attr('cx', 160).attr('cy',22).attr('r',5).attr('fill','#1f77b4');
    legend.append('text').attr('x', 170).attr('y', 26).text(`Humidity (${units?.relativehumidity_2m || '%'})`).style('font-size',12);

    // cleanup on unmount
    return () => {
      if (tipRef.current) {
        try { d3.select(tipRef.current).remove(); } catch (e) {}
      }
    };
  }, [hourly, units, width, height]);

  return <div ref={containerRef} className="weather-chart" style={{ position: 'relative', width: '100%' }} />;
}
